import { unzipSync } from 'fflate';
import type { ImageGenerationApiConfig } from '../types';

/**
 * 全局生图：走 OpenAI 兼容的 images/generations 接口。
 * 配置放在「设置 → API 配置 → 生图」，所有需要 AI 图片的 App 共用；
 * 未配置时调用方自行保持原来的行为。
 */

const IMAGE_REQUEST_TIMEOUT = 180_000;

export function isImageGenerationReady(config?: ImageGenerationApiConfig | null): config is ImageGenerationApiConfig {
    return Boolean(config?.baseUrl?.trim() && config?.model?.trim());
}

/** 用户填 .../v1 时补成 .../v1/images/generations；已经填全的保持不变。 */
export function resolveImagesGenerationUrl(baseUrl: string): string {
    const base = String(baseUrl || '').trim().replace(/\/+$/, '');
    if (!base) return '';
    if (/\/images\/generations$/i.test(base)) return base;
    return `${base}/images/generations`;
}

/** NovelAI 协议：地址后面接 /ai/generate-image；已经填全的保持不变。 */
export function resolveNovelAiUrl(baseUrl: string): string {
    const base = String(baseUrl || '').trim().replace(/\/+$/, '');
    if (!base) return '';
    if (/\/ai\/generate-image$/i.test(base)) return base;
    return `${base}/ai/generate-image`;
}

/** 当前配置走哪套协议。旧配置没有 provider 字段，默认 OpenAI 兼容。 */
export function imageProviderOf(config: ImageGenerationApiConfig): 'openai' | 'novelai' {
    return config.provider === 'novelai' ? 'novelai' : 'openai';
}

function parseImageSize(size?: string): { width: number; height: number } {
    const matched = /(\d+)\s*[x×]\s*(\d+)/i.exec(size || '');
    if (!matched) return { width: 1024, height: 1024 };
    return { width: Number(matched[1]) || 1024, height: Number(matched[2]) || 1024 };
}

/**
 * 自动尺寸：按画面内容猜构图。
 * 头像/特写/方形 → 方图；躺卧/立绘/全身/手机/壁纸 → 竖图；风景/街道/全景/横 → 横图；默认竖图。
 */
export function resolveAutoImageSize(prompt: string, provider: 'openai' | 'novelai'): string {
    const text = String(prompt || '');
    if (/方形|正方形|方图|头像|特写|正面照|证件照/.test(text)) {
        return '1024x1024';
    }
    if (/横|wide|landscape|全景|风景|街道|城市|天空|远景/.test(text)) {
        return provider === 'novelai' ? '1216x832' : '1536x1024';
    }
    return provider === 'novelai' ? '832x1216' : '1024x1536';
}

/** 实际发请求时用的尺寸：auto 交给画面判断，其余原样使用。 */
export function effectiveImageSize(config: ImageGenerationApiConfig, prompt: string): string {
    if (config.size === 'auto') return resolveAutoImageSize(prompt, imageProviderOf(config));
    return config.size || '1024x1024';
}

function bytesToBase64(bytes: Uint8Array): string {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
}

function sniffImageMime(bytes: Uint8Array): string {
    if (bytes[0] === 0x89 && bytes[1] === 0x50) return 'image/png';
    if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
    if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[8] === 0x57 && bytes[9] === 0x45) return 'image/webp';
    return 'image/png';
}

/** NovelAI 返回 ZIP 包，这里解出第一张图；网关直接回图片时也兼容。 */
async function novelAiResponseToDataUrl(res: Response): Promise<string> {
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (contentType.startsWith('image/')) {
        const blob = await res.blob();
        return await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(reader.error || new Error('图片读取失败'));
            reader.readAsDataURL(blob);
        });
    }
    const buffer = new Uint8Array(await res.arrayBuffer());
    try {
        const files = unzipSync(buffer);
        const key = Object.keys(files).find(name => /\.(png|webp|jpe?g)$/i.test(name)) || Object.keys(files)[0];
        if (key) {
            const data = files[key];
            return `data:${sniffImageMime(data)};base64,${bytesToBase64(data)}`;
        }
    } catch {
        // 不是 ZIP，按原始图片处理
    }
    return `data:${sniffImageMime(buffer)};base64,${bytesToBase64(buffer)}`;
}

function novelAiRequestBody(config: ImageGenerationApiConfig, prompt: string, negative: string, size: string): Record<string, unknown> {
    const { width, height } = parseImageSize(size);
    const model = config.model.trim();
    const usesV4Prompt = /diffusion-[45]/i.test(model);
    const parameters: Record<string, unknown> = {
        width,
        height,
        scale: 5,
        sampler: 'k_euler_ancestral',
        steps: 28,
        n_samples: 1,
        ucPreset: 0,
        qualityToggle: true,
        dynamic_thresholding: false,
        controlnet_strength: 1,
        legacy: false,
        add_original_image: false,
        cfg_rescale: 0,
        noise_schedule: 'karras',
        seed: Math.floor(Math.random() * 4294967295),
        negative_prompt: negative,
        ...(usesV4Prompt ? { params_version: 3 } : {}),
    };
    if (usesV4Prompt) {
        parameters.v4_prompt = { caption: { base_caption: prompt, char_captions: [] }, use_coords: false, use_order: true };
        parameters.v4_negative_prompt = { caption: { base_caption: negative, char_captions: [] }, legacy_uc: false };
    }
    return { input: prompt, model, action: 'generate', parameters };
}

/** 按服务商协议发一次生图请求，返回 data URL。 */
async function requestGeneratedImage(
    config: ImageGenerationApiConfig,
    finalPrompt: string,
    signal: AbortSignal,
): Promise<string> {
    const negative = config.negativePrompt?.trim() || '';
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (config.apiKey.trim()) headers.Authorization = `Bearer ${config.apiKey.trim()}`;
    const size = effectiveImageSize(config, finalPrompt);

    if (imageProviderOf(config) === 'novelai') {
        const url = resolveNovelAiUrl(config.baseUrl);
        if (!url) throw new Error('请先在设置里填写生图 API 地址');
        const res = await fetch(url, {
            method: 'POST',
            headers,
            body: JSON.stringify(novelAiRequestBody(config, finalPrompt, negative, size)),
            signal,
        });
        if (!res.ok) {
            const detail = await res.text().catch(() => '');
            throw new Error(`生图失败 HTTP ${res.status}${detail ? `：${detail.slice(0, 160)}` : ''}`);
        }
        return novelAiResponseToDataUrl(res);
    }

    const url = resolveImagesGenerationUrl(config.baseUrl);
    if (!url) throw new Error('请先在设置里填写生图 API 地址');
    const call = (withResponseFormat: boolean, withNegative: boolean) => fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
            model: config.model.trim(),
            prompt: finalPrompt,
            n: 1,
            size,
            ...(withResponseFormat ? { response_format: 'b64_json' } : {}),
            ...(withNegative && negative ? { negative_prompt: negative } : {}),
        }),
        signal,
    });
    // 少数兼容服务不认 response_format 或 negative_prompt，400 时逐项去掉再试。
    let res = await call(true, true);
    if (!res.ok && res.status === 400) res = await call(false, true);
    if (!res.ok && res.status === 400 && negative) res = await call(false, false);
    if (!res.ok) {
        const detail = await res.text().catch(() => '');
        throw new Error(`生图失败 HTTP ${res.status}${detail ? `：${detail.slice(0, 160)}` : ''}`);
    }
    const json = await res.json();
    const item = Array.isArray(json?.data) ? json.data[0] : undefined;
    const b64 = item?.b64_json || json?.b64_json;
    if (typeof b64 === 'string' && b64) return `data:image/png;base64,${b64}`;
    const remote = item?.url || json?.url;
    if (typeof remote === 'string' && remote) return urlToDataUrl(remote);
    throw new Error('生图接口没有返回图片');
}

/** 远程图片尽量转成 data URL，避免链接过期或跨域限制；转不了就原样返回。 */
async function urlToDataUrl(url: string): Promise<string> {
    try {
        const res = await fetch(url);
        if (!res.ok) return url;
        const blob = await res.blob();
        return await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(reader.error || new Error('图片读取失败'));
            reader.readAsDataURL(blob);
        });
    } catch {
        return url;
    }
}

export interface GenerateImageOptions {
    signal?: AbortSignal;
    /** 画面中的人物：优先读角色设置页的 imagePrompt，其次全局 characterPrompts[id]（旧数据），最后 persona 兜底。 */
    character?: { id: string; name?: string; persona?: string; imagePrompt?: string };
    /** 明确的外观描述（如路人），优先级高于角色配置与人设。 */
    appearance?: string;
}

/**
 * 拼出生图的正向提示词：全局正向提示词 → 人物外观 → 本次画面描述。
 * 角色：手填外观优先，留空用人设；NPC：用生成时写好的外观。
 * 负向提示词单独走请求参数，不拼进这里。
 */
export function buildImagePrompt(config: ImageGenerationApiConfig, scene: string, options: GenerateImageOptions): string {
    const sections: string[] = [];
    const positive = config.positivePrompt?.trim();
    if (positive) sections.push(positive);

    // 外观读取顺序：显式 appearance > 角色设置页 imagePrompt > 全局 characterPrompts[id]（旧数据）> persona 兜底
    const legacyConfigured = options.character ? config.characterPrompts?.[options.character.id]?.trim() : '';
    const appearance = options.appearance?.trim()
        || options.character?.imagePrompt?.trim()
        || legacyConfigured
        || options.character?.persona?.trim();
    if (options.character || appearance) {
        const name = options.character?.name?.trim();
        const appearanceText = appearance ? appearance.slice(0, 600) : '';
        if (name && appearanceText) sections.push(`【人物外观】${name}：${appearanceText}`);
        else if (name) sections.push(`【画面人物】${name}`);
        else if (appearanceText) sections.push(`【人物外观】${appearanceText}`);
    }

    sections.push(scene);
    return sections.join('\n');
}

/** 详细返回：图片 + 完整 prompt 信息，供 Gallery 存储与重绘使用。 */
export interface GeneratedImageResult {
    dataUrl: string;
    fullPrompt: string;           // 拼好的完整正向 prompt（全局正向 + 角色外观 + 场景）
    sceneDescription: string;     // 原始场景描述（没拼全局/角色之前的那段）
    negativePrompt: string;       // 负向提示词（可能为空）
    globalPositive: string;       // 全局正向（可能为空）
    characterAppearance: string;  // 拼进 prompt 的角色外观片段（可能为空）
}

export async function generateImage(
    config: ImageGenerationApiConfig,
    prompt: string,
    options: GenerateImageOptions = {},
): Promise<string> {
    if (!config.baseUrl?.trim()) throw new Error('请先在设置里填写生图 API 地址');
    if (!config.model.trim()) throw new Error('请先在设置里填写生图模型');
    const text = prompt.trim();
    if (!text) throw new Error('先写点内容，或描述想生成的画面');
    const finalPrompt = buildImagePrompt(config, text, options);

    // 浏览器直接调接口可能很久，给个上限，避免按钮一直转圈。
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), IMAGE_REQUEST_TIMEOUT);
    const signal = options.signal ?? controller.signal;

    try {
        return await requestGeneratedImage(config, finalPrompt, signal);
    } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') {
            throw new Error('生图超时，请稍后重试');
        }
        throw error;
    } finally {
        clearTimeout(timer);
    }
}

/**
 * 详细版生图：返回完整 prompt 信息 + 图片，供 Gallery 存储和重绘使用。
 * 内部实现与 generateImage 完全相同，只是返回值包含额外元数据。
 */
export async function generateImageDetailed(
    config: ImageGenerationApiConfig,
    scene: string,
    options: GenerateImageOptions = {},
): Promise<GeneratedImageResult> {
    if (!config.baseUrl?.trim()) throw new Error('请先在设置里填写生图 API 地址');
    if (!config.model.trim()) throw new Error('请先在设置里填写生图模型');
    const text = scene.trim();
    if (!text) throw new Error('先写点内容，或描述想生成的画面');
    const finalPrompt = buildImagePrompt(config, text, options);
    const negative = config.negativePrompt?.trim() || '';
    const globalPositive = config.positivePrompt?.trim() || '';

    // 把角色外观片段也抽出来，供 Gallery 展示时分区域（读取顺序与 buildImagePrompt 一致）
    const legacyConfigured = options.character ? config.characterPrompts?.[options.character.id]?.trim() : '';
    const appearanceRaw = options.appearance?.trim()
        || options.character?.imagePrompt?.trim()
        || legacyConfigured
        || options.character?.persona?.trim()
        || '';
    let characterAppearance = '';
    if (options.character?.name?.trim() && appearanceRaw) {
        characterAppearance = `【人物外观】${options.character.name.trim()}：${appearanceRaw.slice(0, 600)}`;
    } else if (options.character?.name?.trim()) {
        characterAppearance = `【画面人物】${options.character.name.trim()}`;
    } else if (appearanceRaw) {
        characterAppearance = `【人物外观】${appearanceRaw.slice(0, 600)}`;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), IMAGE_REQUEST_TIMEOUT);
    const signal = options.signal ?? controller.signal;

    try {
        const dataUrl = await requestGeneratedImage(config, finalPrompt, signal);
        return { dataUrl, fullPrompt: finalPrompt, sceneDescription: text, negativePrompt: negative, globalPositive, characterAppearance };
    } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') throw new Error('生图超时，请稍后重试');
        throw error;
    } finally {
        clearTimeout(timer);
    }
}

/**
 * 向 OpenAI 兼容接口探测可用的生图模型列表（GET {baseUrl}/models）。
 * 只返回名字里带生图关键词的；拿不到就返回空数组。
 */
export async function fetchAvailableImageModels(baseUrl: string, apiKey?: string): Promise<string[]> {
    const url = `${String(baseUrl || '').trim().replace(/\/+$/, '')}/models`;
    if (!url) return [];
    try {
        const res = await fetch(url, {
            method: 'GET',
            headers: apiKey?.trim() ? { Authorization: `Bearer ${apiKey.trim()}` } : {},
        });
        if (!res.ok) return [];
        const json = await res.json();
        const items: any[] = Array.isArray(json?.data) ? json.data : [];
        const keywordRe = /(dall|image|flux|sdxl|sd3|stable|diffusion|kolors|wanx|ideogram|replicate|playground|midjourney|imagen)/i;
        return items
            .map(m => String(m?.id || ''))
            .filter(id => keywordRe.test(id) && !/inpainting/i.test(id))
            .sort();
    } catch {
        return [];
    }
}

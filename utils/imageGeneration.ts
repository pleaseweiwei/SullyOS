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
    const url = resolveImagesGenerationUrl(config.baseUrl);
    if (!url) throw new Error('请先在设置里填写生图 API 地址');
    if (!config.model.trim()) throw new Error('请先在设置里填写生图模型');
    const text = prompt.trim();
    if (!text) throw new Error('先写点内容，或描述想生成的画面');
    const finalPrompt = buildImagePrompt(config, text, options);

    // 浏览器直接调接口可能很久，给个上限，避免按钮一直转圈。
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), IMAGE_REQUEST_TIMEOUT);
    const signal = options.signal ?? controller.signal;

    const negative = config.negativePrompt?.trim() || '';
    const call = (withResponseFormat: boolean, withNegative: boolean) => fetch(url, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...(config.apiKey.trim() ? { Authorization: `Bearer ${config.apiKey.trim()}` } : {}),
        },
        body: JSON.stringify({
            model: config.model.trim(),
            prompt: finalPrompt,
            n: 1,
            size: config.size || '1024x1024',
            ...(withResponseFormat ? { response_format: 'b64_json' } : {}),
            ...(withNegative && negative ? { negative_prompt: negative } : {}),
        }),
        signal,
    });

    try {
        // 少数兼容服务不认 response_format 或 negative_prompt，400 时逐项去掉再试。
        let res = await call(true, true);
        if (!res.ok && res.status === 400) {
            res = await call(false, true);
        }
        if (!res.ok && res.status === 400 && negative) {
            res = await call(false, false);
        }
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
    const url = resolveImagesGenerationUrl(config.baseUrl);
    if (!url) throw new Error('请先在设置里填写生图 API 地址');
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

    const call = (withResponseFormat: boolean, withNegative: boolean) => fetch(url, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...(config.apiKey.trim() ? { Authorization: `Bearer ${config.apiKey.trim()}` } : {}),
        },
        body: JSON.stringify({
            model: config.model.trim(),
            prompt: finalPrompt,
            n: 1,
            size: config.size || '1024x1024',
            ...(withResponseFormat ? { response_format: 'b64_json' } : {}),
            ...(withNegative && negative ? { negative_prompt: negative } : {}),
        }),
        signal,
    });

    try {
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
        let dataUrl: string;
        if (typeof b64 === 'string' && b64) {
            dataUrl = `data:image/png;base64,${b64}`;
        } else {
            const remote = item?.url || json?.url;
            if (typeof remote !== 'string' || !remote) throw new Error('生图接口没有返回图片');
            dataUrl = await urlToDataUrl(remote);
        }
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
        const keywordRe = /(dall|image|flux|sdxl|sd3|stable|kolors|wanx|ideogram|replicate|playground|midjourney|imagen)/i;
        return items
            .map(m => String(m?.id || ''))
            .filter(id => keywordRe.test(id))
            .sort();
    } catch {
        return [];
    }
}

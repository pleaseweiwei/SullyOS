/**
 * OpenAI 兼容 TTS 适配器（POST /v1/audio/speech）。
 *
 * 与 MiniMax / ElevenLabs 保持同一套契约：返回 blob + blob URL，
 * 聊天、见面、电话都通过 ttsRouter 调用，不需要各自分支。
 * 浏览器直连；如果用的是支持 CORS 的兼容中转，也能直接工作。
 */
import type { APIConfig, CharacterProfile } from '../types';
import { normalizeApiKey } from './minimaxApiKey';
import { hashTtsParams, getCachedTts, saveCachedTts } from './ttsCache';
import { cleanTextForTts, cleanVoiceMarkupForDisplay, type TtsResult, type TtsSynthesisOptions } from './minimaxTts';

export const DEFAULT_OPENAI_TTS_BASE_URL = 'https://api.openai.com/v1';
export const DEFAULT_OPENAI_TTS_MODEL = 'tts-1';
export const DEFAULT_OPENAI_TTS_VOICE = 'alloy';

export const OPENAI_TTS_MODELS = ['tts-1', 'tts-1-hd', 'gpt-4o-mini-tts'];
export const OPENAI_TTS_VOICES = ['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer', 'verse'];

/** OpenAI TTS 不支持 Audio Tags，让模型只写会说出口的普通话。 */
export const OPENAI_VOICE_ACTING_GUIDE = `### OpenAI 语音表演规则

你写的是马上会被角色亲口说出来的台词，不是小说旁白。只写会说出口的话，保持口语化、自然、有长短句变化；不要写“她轻声说道”一类叙述。

当前语音引擎不支持 Audio Tags、圆括号动作词、SSML 或停顿标记，**不要输出方括号、圆括号演出指令**，否则它们可能被原样念出来。情绪和停顿只靠措辞、语气词、逗号、句号、省略号、破折号与自然换行表达。`;

export const resolveOpenAiTtsApiKey = (apiConfig: APIConfig): string =>
    normalizeApiKey(apiConfig.openAiTtsApiKey || '');

export const resolveOpenAiTtsBaseUrl = (apiConfig: APIConfig): string =>
    (apiConfig.openAiTtsBaseUrl || DEFAULT_OPENAI_TTS_BASE_URL).trim().replace(/\/+$/, '');

export const resolveOpenAiTtsModel = (apiConfig: APIConfig): string =>
    (apiConfig.openAiTtsModel || DEFAULT_OPENAI_TTS_MODEL).trim();

/** 角色单独填了音色就优先用，否则用全局默认。 */
export const resolveOpenAiTtsVoice = (apiConfig: APIConfig, char?: CharacterProfile): string =>
    (char?.voiceProfile?.openAiVoice || apiConfig.openAiTtsVoice || DEFAULT_OPENAI_TTS_VOICE).trim();

/** 用户填 .../v1 时补成 .../v1/audio/speech；已经填全的保持不变。 */
export const resolveOpenAiSpeechUrl = (baseUrl: string): string => {
    const base = String(baseUrl || '').trim().replace(/\/+$/, '');
    if (!base) return '';
    if (/\/audio\/speech$/i.test(base)) return base;
    return `${base}/audio/speech`;
};

/** OpenAI TTS 没有标签语法，所有方括号/圆括号演出指令都删掉再读。 */
export const cleanTextForTtsOpenAi = (raw: string): string =>
    cleanTextForTts(raw)
        .replace(/\[[^\[\]\r\n]{1,80}\]/g, '')
        .replace(/\([^)]{1,80}\)/g, '')
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/[ \t]+([，。！？、；：,.!?…])/g, '$1')
        .trim();

export const stripOpenAiMarkupForDisplay = (text?: string | null): string =>
    cleanVoiceMarkupForDisplay(text);

const clampSpeed = (value: unknown): number | undefined => {
    const numeric = Number(value);
    if (!Number.isFinite(numeric) || numeric <= 0) return undefined;
    return Math.max(0.25, Math.min(4, numeric));
};

export interface OpenAiTtsRequestBody {
    model: string;
    input: string;
    voice: string;
    response_format: 'mp3';
    speed?: number;
}

export const buildOpenAiTtsRequestBody = (
    text: string,
    char: CharacterProfile,
    apiConfig: APIConfig,
): OpenAiTtsRequestBody => {
    const spoken = cleanTextForTtsOpenAi(text);
    const speed = clampSpeed(char.voiceProfile?.speed);
    return {
        model: resolveOpenAiTtsModel(apiConfig),
        input: spoken,
        voice: resolveOpenAiTtsVoice(apiConfig, char),
        response_format: 'mp3',
        ...(speed && speed !== 1 ? { speed } : {}),
    };
};

const friendlyOpenAiTtsError = (status: number, detail: string): string => {
    const clean = (detail || '').trim();
    if (status === 401 || status === 403) return 'OpenAI 语音 API Key 无效或没有 TTS 权限';
    if (status === 404) return 'OpenAI 语音接口不存在，请检查地址或模型';
    if (status === 429) return 'OpenAI 语音请求过于频繁或额度不足，请稍后再试';
    return `OpenAI 语音合成失败 (HTTP ${status})${clean ? `：${clean.slice(0, 200)}` : ''}`;
};

const fetchOpenAiAudio = async (
    url: string,
    apiKey: string,
    payload: OpenAiTtsRequestBody,
    signal?: AbortSignal,
): Promise<Blob> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120_000);
    try {
        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
            },
            body: JSON.stringify(payload),
            signal: signal ?? controller.signal,
        });
        if (!response.ok) {
            let detail = '';
            try { detail = await response.text(); } catch { /* ignore */ }
            throw new Error(friendlyOpenAiTtsError(response.status, detail));
        }
        const blob = await response.blob();
        if (!blob.size) throw new Error('OpenAI 语音接口返回了空音频');
        return blob;
    } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') {
            throw new Error('OpenAI 语音合成超时，请稍后重试');
        }
        throw error;
    } finally {
        clearTimeout(timer);
    }
};

export async function synthesizeSpeechOpenAiDetailed(
    text: string,
    char: CharacterProfile,
    apiConfig: APIConfig,
    options?: TtsSynthesisOptions,
): Promise<TtsResult> {
    const apiKey = resolveOpenAiTtsApiKey(apiConfig);
    if (!apiKey) throw new Error('缺少 OpenAI 语音 API Key');
    const url = resolveOpenAiSpeechUrl(resolveOpenAiTtsBaseUrl(apiConfig));
    if (!url) throw new Error('请先在设置里填写 OpenAI 语音接口地址');

    const payload = buildOpenAiTtsRequestBody(text, char, apiConfig);
    if (!payload.input) throw new Error('OpenAI 语音合成文本为空');

    const cacheKey = hashTtsParams({ kind: 'openai-tts', url, ...payload });
    const cached = await getCachedTts(cacheKey, options?.messageLookup);
    if (cached) return { url: URL.createObjectURL(cached), blob: cached };

    const blob = await fetchOpenAiAudio(url, apiKey, payload, options?.signal);
    if (!options?.messageLookup) saveCachedTts(cacheKey, blob).catch(() => { /* 缓存失败不影响播放 */ });
    return { url: URL.createObjectURL(blob), blob };
}

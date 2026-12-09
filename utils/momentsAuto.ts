import type { APIConfig, ApiPreset, CharacterProfile, UserProfile } from '../types';
import { fetchLlm } from './anthropicApi';
import { resolveDialogueApi } from './characterApi';
import { extractContent, safeResponseJson } from './safeApi';
import type { MomentPostFrequency } from './moments';

/**
 * 角色自动发帖。
 *
 * 频率表存在 moment_settings（随备份走），下一次触发时刻存在 localStorage——
 * 和 VR 调度器一样，排程只是本地运行时状态，不导入到新设备时也不会凭空补发一堆。
 * 真正生成仍由朋友圈页面在挂载/回到前台/每分钟检查时驱动；打开 App 时会补发一次
 * 已经过期的角色，不会按错过的时间连发。
 */

const STORAGE_KEY = 'moment_auto_schedules';

type ActiveFrequency = Exclude<MomentPostFrequency, 'off'>;

export const MOMENT_FREQUENCY_LABELS: Record<MomentPostFrequency, string> = {
    off: '关闭',
    low: '低 · 6~12 小时',
    medium: '中 · 2~5 小时',
    high: '高 · 30~90 分钟',
};

const FREQUENCY_RANGE_MS: Record<ActiveFrequency, [number, number]> = {
    low: [6 * 60 * 60 * 1000, 12 * 60 * 60 * 1000],
    medium: [2 * 60 * 60 * 1000, 5 * 60 * 60 * 1000],
    high: [30 * 60 * 1000, 90 * 60 * 1000],
};

interface AutoState {
    freq: ActiveFrequency;
    nextAt: number;
}

type AutoStateMap = Record<string, AutoState>;

function loadState(): AutoStateMap {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : {};
        return parsed && typeof parsed === 'object' ? parsed as AutoStateMap : {};
    } catch {
        return {};
    }
}

function saveState(map: AutoStateMap) {
    if (Object.keys(map).length === 0) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
}

/** 在频率区间里随机取一个间隔，避免所有角色整点一起发。 */
export function randomAutoDelay(freq: ActiveFrequency): number {
    const [min, max] = FREQUENCY_RANGE_MS[freq];
    return Math.round(min + Math.random() * (max - min));
}

/**
 * 用当前频率表对账本地排程：新开的角色从现在起算，改频率的重排，关闭/删除的清理。
 * 返回对账后的排程表。
 */
export function syncAutoSchedules(frequencies: Record<string, MomentPostFrequency>): AutoStateMap {
    const map = loadState();
    let changed = false;
    const now = Date.now();

    for (const [charId, freq] of Object.entries(frequencies)) {
        if (freq === 'off') {
            if (map[charId]) {
                delete map[charId];
                changed = true;
            }
            continue;
        }
        const existing = map[charId];
        if (!existing || existing.freq !== freq) {
            map[charId] = { freq, nextAt: now + randomAutoDelay(freq) };
            changed = true;
        }
    }

    for (const charId of Object.keys(map)) {
        const freq = frequencies[charId];
        if (!freq || freq === 'off') {
            delete map[charId];
            changed = true;
        }
    }

    if (changed) saveState(map);
    return map;
}

/** 到点该发帖的角色，最多返回前几个，避免一次补发太多。 */
export function getDueCharacterIds(limit = 3): string[] {
    const now = Date.now();
    return Object.entries(loadState())
        .filter(([, state]) => state.nextAt <= now)
        .sort((a, b) => a[1].nextAt - b[1].nextAt)
        .slice(0, limit)
        .map(([charId]) => charId);
}

export function getNextFireAt(charId: string): number | null {
    const state = loadState()[charId];
    return state ? state.nextAt : null;
}

/** 记一次已触发，并排下一次。没有排程（手动立即发）时什么都不做。 */
export function markAutoFired(charId: string) {
    const map = loadState();
    const state = map[charId];
    if (!state) return;
    state.nextAt = Date.now() + randomAutoDelay(state.freq);
    saveState(map);
}

/** 清掉本地排程（用户全部关闭自动发帖时用）。 */
export function clearAutoSchedules() {
    saveState({});
}

function parseDraft(content: string): { text: string; location?: string } | null {
    const raw = content.trim()
        .replace(/^```(?:json)?/i, '')
        .replace(/```$/, '')
        .trim();
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
        try {
            const parsed = JSON.parse(jsonMatch[0]) as { text?: unknown; location?: unknown };
            const text = String(parsed.text ?? '').trim();
            if (text) {
                const location = String(parsed.location ?? '').trim();
                return { text: text.slice(0, 600), ...(location ? { location: location.slice(0, 40) } : {}) };
            }
        } catch {
            // 不是合法 JSON 就按纯文本兜底
        }
    }
    const text = raw.replace(/^["“]|["”]$/g, '').trim();
    return text ? { text: text.slice(0, 600) } : null;
}

/**
 * 让角色按人设写一条朋友圈。失败抛错，由调用方决定是否重排。
 * 只用角色卡上的设定（描述 / 系统提示 / 世界观），不读私聊，也不写记忆。
 */
export async function generateMomentDraft(
    char: CharacterProfile,
    user: UserProfile,
    globalApi: APIConfig,
    presets: readonly ApiPreset[] = [],
    recentTexts: string[] = [],
): Promise<{ text: string; location?: string } | null> {
    const api = resolveDialogueApi(globalApi, char, undefined, presets);
    const baseUrl = String(api.baseUrl || '').replace(/\/+$/, '');
    if (!baseUrl || !api.model) throw new Error('这个角色没有可用的对话 API');

    const persona = [char.description, char.systemPrompt, char.worldview]
        .filter(Boolean)
        .join('\n')
        .slice(0, 2600);
    const recent = recentTexts.filter(Boolean).slice(0, 5);
    const userName = user?.name?.trim() || '对方';

    const prompt = `你在扮演「${char.name}」，现在要发一条微信朋友圈动态。

## 角色设定
${persona || `（没有更多设定，按「${char.name}」这个名字自然发挥）`}

## 和用户的关系
用户叫「${userName}」。朋友圈是公开记录，不要直接对用户说话，也不要写成私聊回复。

## 写作要求
- 完全用「${char.name}」的第一人称口吻，像真人随手记录生活。
- 1~3 句，口语化，有具体的生活细节、心情或小事件，不要写成小说，不要解释设定。
- 不要提到 AI、模型、提示词，不要用「作为一个…」这类出戏的表达。
- 有时可以带一个自然的地点；没有就留空。
- 不要和最近发过的动态重复：${recent.length ? recent.join(' / ') : '（还没有发过）'}

## 输出格式
只输出一个 JSON 对象，不要代码围栏、不要额外说明：
{"text":"动态正文","location":"地点或空字符串"}`;

    const res = await fetchLlm(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...(api.apiKey ? { Authorization: `Bearer ${api.apiKey}` } : {}),
        },
        body: JSON.stringify({
            model: api.model,
            messages: [
                { role: 'system', content: '你是一个真实的人，正在随手发朋友圈。只输出要求的 JSON。' },
                { role: 'user', content: prompt },
            ],
            temperature: 0.95,
            max_tokens: 400,
            stream: false,
        }),
        __sullyMeta: {
            appId: 'moments',
            appName: '朋友圈',
            charId: char.id,
            charName: char.name,
            purpose: '自动发帖',
        },
    } as RequestInit);

    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await safeResponseJson(res);
    return parseDraft(extractContent(data));
}

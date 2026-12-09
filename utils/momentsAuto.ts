import type { APIConfig, ApiPreset, CharacterProfile, UserProfile } from '../types';
import { fetchLlm } from './anthropicApi';
import { resolveDialogueApi } from './characterApi';
import { extractContent, safeResponseJson } from './safeApi';
import type { MomentNpc, MomentPostFrequency } from './moments';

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

function parseJsonArray(content: string): unknown[] {
    const raw = content.trim()
        .replace(/^```(?:json)?/i, '')
        .replace(/```$/, '')
        .trim();
    const match = raw.match(/\[[\s\S]*\]/);
    if (!match) return [];
    try {
        const parsed = JSON.parse(match[0]);
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

/** 让归属角色帮忙构思几个朋友圈路人。只出名字、人设和外观，头像由调用方走生图接口。 */
export async function generateMomentNpcs(
    owner: CharacterProfile,
    count: number,
    existingNames: string[],
    globalApi: APIConfig,
    presets: readonly ApiPreset[] = [],
): Promise<Array<{ name: string; persona: string; appearance: string }>> {
    const api = resolveDialogueApi(globalApi, owner, undefined, presets);
    const baseUrl = String(api.baseUrl || '').replace(/\/+$/, '');
    if (!baseUrl || !api.model) throw new Error('这个角色没有可用的对话 API');

    const persona = [owner.description, owner.systemPrompt, owner.worldview]
        .filter(Boolean)
        .join('\n')
        .slice(0, 2200);
    const existing = existingNames.filter(Boolean).slice(0, 30);
    const prompt = `你在为角色「${owner.name}」的世界构思朋友圈里的路人网友。

## 角色与世界观
${persona || `（按「${owner.name}」这个名字自然发挥）`}

## 要求
- 生成 ${count} 个真实感很强的普通人，可以是「${owner.name}」的同事、邻居、同学、网友、常去的店老板等，也可以是互不相识的陌生网友。
- 名字像真实的中文姓名或网名，不要重复已有名字：${existing.length ? existing.join('、') : '（暂无）'}
- 不要用「${owner.name}」本人或用户的名字。
- 每个人一句话人设（20~60 字），写清身份、性格，以及和「${owner.name}」大概是什么关系。
- 每个人再写一句固定外观（20~50 字）：年龄感、发型、五官特征、体型、常见穿搭。之后生图会一直沿用，不要写临时动作或场景。

## 输出格式
只输出 JSON 数组，不要代码围栏、不要额外说明：
[{"name":"名字","persona":"一句话人设","appearance":"固定外观"}]`;

    const res = await fetchLlm(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...(api.apiKey ? { Authorization: `Bearer ${api.apiKey}` } : {}),
        },
        body: JSON.stringify({
            model: api.model,
            messages: [
                { role: 'system', content: '你在为故事世界设计真实感强的普通人。只输出要求的 JSON 数组。' },
                { role: 'user', content: prompt },
            ],
            temperature: 0.9,
            max_tokens: 700,
            stream: false,
        }),
        __sullyMeta: {
            appId: 'moments',
            appName: '朋友圈',
            charId: owner.id,
            charName: owner.name,
            purpose: '生成路人',
        },
    } as RequestInit);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const arr = parseJsonArray(extractContent(await safeResponseJson(res)));
    const seen = new Set(existingNames.map(name => name.trim()).filter(Boolean));
    const out: Array<{ name: string; persona: string; appearance: string }> = [];
    for (const item of arr) {
        const record = item as { name?: unknown; persona?: unknown; appearance?: unknown };
        const name = String(record?.name ?? '').trim().slice(0, 20);
        const text = String(record?.persona ?? '').trim().slice(0, 120);
        const appearance = String(record?.appearance ?? '').trim().slice(0, 160);
        if (!name || !text || seen.has(name)) continue;
        seen.add(name);
        out.push({ name, persona: text, appearance });
        if (out.length >= count) break;
    }
    return out;
}

/** 路人按自己的人设发一条朋友圈，使用归属角色的对话 API。 */
export async function generateNpcMomentDraft(
    npc: MomentNpc,
    owner: CharacterProfile,
    user: UserProfile,
    globalApi: APIConfig,
    presets: readonly ApiPreset[] = [],
    recentTexts: string[] = [],
): Promise<{ text: string; location?: string } | null> {
    const api = resolveDialogueApi(globalApi, owner, undefined, presets);
    const baseUrl = String(api.baseUrl || '').replace(/\/+$/, '');
    if (!baseUrl || !api.model) throw new Error('归属角色没有可用的对话 API');

    const userName = user?.name?.trim() || '对方';
    const recent = recentTexts.filter(Boolean).slice(0, 5);
    const prompt = `你在扮演朋友圈里的一个普通网友「${npc.name}」。

## 你的人设
${npc.persona}

## 你的朋友圈
你认识「${owner.name}」，也和用户「${userName}」在同一个朋友圈里，但你们不一定熟。
现在你要发一条自己的朋友圈动态。

## 写作要求
- 完全用「${npc.name}」的第一人称口吻，像一个普通网友随手记录生活。
- 1~3 句，口语化，有具体的生活细节、吐槽或小情绪，不要写成小说。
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
                { role: 'system', content: '你是一个普通网友，正在随手发朋友圈。只输出要求的 JSON。' },
                { role: 'user', content: prompt },
            ],
            temperature: 0.95,
            max_tokens: 400,
            stream: false,
        }),
        __sullyMeta: {
            appId: 'moments',
            appName: '朋友圈',
            charId: owner.id,
            charName: npc.name,
            purpose: '路人发帖',
        },
    } as RequestInit);

    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return parseDraft(extractContent(await safeResponseJson(res)));
}

export interface GeneratedRelation {
    fromName: string;
    toName: string;
    label: string;
}

/** 为角色和它名下的路人补一张关系网。只返回名字和关系词，由调用方换成稳定 ID。 */
export async function generateMomentRelations(
    owner: CharacterProfile,
    npcs: MomentNpc[],
    globalApi: APIConfig,
    presets: readonly ApiPreset[] = [],
): Promise<GeneratedRelation[]> {
    if (npcs.length === 0) return [];
    const api = resolveDialogueApi(globalApi, owner, undefined, presets);
    const baseUrl = String(api.baseUrl || '').replace(/\/+$/, '');
    if (!baseUrl || !api.model) throw new Error('这个角色没有可用的对话 API');

    const roster = [
        `- ${owner.name}：${(owner.description || owner.systemPrompt || '本尊').slice(0, 100)}`,
        ...npcs.map(npc => `- ${npc.name}：${npc.persona}`),
    ].join('\n');
    const prompt = `为下面的朋友圈人物补一张关系网。

## 人物
${roster}

## 要求
- 只使用上面出现过的名字，不要编新名字。
- 输出 3~8 条关系，尽量让每个人都有至少一条连线。
- 关系要符合人物身份和性格，label 用简短的中文关系词：同事、邻居、老同学、朋友、闺蜜、暗恋、互相看不顺眼、常去咖啡店的老板 等。
- 不要输出自己对自己的关系。

## 输出格式
只输出 JSON 数组，不要代码围栏、不要额外说明：
[{"from":"名字","to":"另一个名字","label":"关系"}]`;

    const res = await fetchLlm(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...(api.apiKey ? { Authorization: `Bearer ${api.apiKey}` } : {}),
        },
        body: JSON.stringify({
            model: api.model,
            messages: [
                { role: 'system', content: '你在设计一群普通人之间真实的社会关系。只输出要求的 JSON 数组。' },
                { role: 'user', content: prompt },
            ],
            temperature: 0.85,
            max_tokens: 600,
            stream: false,
        }),
        __sullyMeta: {
            appId: 'moments',
            appName: '朋友圈',
            charId: owner.id,
            charName: owner.name,
            purpose: '生成关系网',
        },
    } as RequestInit);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const arr = parseJsonArray(extractContent(await safeResponseJson(res)));
    const names = new Set([owner.name, ...npcs.map(npc => npc.name)]);
    const seen = new Set<string>();
    const out: GeneratedRelation[] = [];
    for (const item of arr) {
        const record = item as { from?: unknown; to?: unknown; label?: unknown };
        const fromName = String(record?.from ?? '').trim();
        const toName = String(record?.to ?? '').trim();
        const label = String(record?.label ?? '').trim().slice(0, 20);
        if (!fromName || !toName || !label) continue;
        if (!names.has(fromName) || !names.has(toName) || fromName === toName) continue;
        const key = [fromName, toName].sort().join('|');
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ fromName, toName, label });
        if (out.length >= 8) break;
    }
    return out;
}

export interface MomentNpcReaction {
    name: string;
    action: 'like' | 'comment';
    text?: string;
    /** 想回复谁：同批另一位路人的名字，或帖子作者的名字。 */
    replyTo?: string;
}

/** 能对动态做出反应的人：同分组的角色或路人。 */
export interface MomentReactor {
    id: string;
    name: string;
    persona: string;
    avatar: string;
    kind: 'character' | 'npc';
}

/** 让同分组的人看完一条动态后决定点赞还是留言；同一批里可以互相接话。 */
export async function generateMomentReactions(
    postText: string,
    postAuthorName: string,
    reactors: MomentReactor[],
    owner: CharacterProfile,
    globalApi: APIConfig,
    presets: readonly ApiPreset[] = [],
): Promise<MomentNpcReaction[]> {
    if (reactors.length === 0) return [];
    const api = resolveDialogueApi(globalApi, owner, undefined, presets);
    const baseUrl = String(api.baseUrl || '').replace(/\/+$/, '');
    if (!baseUrl || !api.model) return [];

    const roster = reactors.slice(0, 12).map(item => `- ${item.name}：${item.persona}`).join('\n');
    const prompt = `朋友圈里刚出现了一条动态：

作者：${postAuthorName}
正文：${postText || '（只有图片）'}

你可以从下面这份名单里挑 1~3 位，让他们看到这条动态后做出反应：

${roster}

## 要求
- 只使用上面名单里的名字，不要编新名字。
- 每个人最多一个动作：点赞（like）或留言（comment）。
- 留言要像普通网友：5~40 字，口语化，可以吐槽、接梗、追问、表示赞同或不同意见。
- 可以有人回复另一个人（replyTo 填对方名字），形成一两句互相接话；也可以只评论作者。
- 不是每个人都要说话，可以只点赞。

## 输出格式
只输出 JSON 数组，不要代码围栏、不要额外说明：
[{"name":"路人名","action":"like","replyTo":""},{"name":"另一个路人","action":"comment","text":"留言内容","replyTo":"作者名或另一位路人名"}]`;

    const res = await fetchLlm(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...(api.apiKey ? { Authorization: `Bearer ${api.apiKey}` } : {}),
        },
        body: JSON.stringify({
            model: api.model,
            messages: [
                { role: 'system', content: '你在模拟朋友圈里的普通网友反应。只输出要求的 JSON 数组。' },
                { role: 'user', content: prompt },
            ],
            temperature: 0.9,
            max_tokens: 400,
            stream: false,
        }),
        __sullyMeta: {
            appId: 'moments',
            appName: '朋友圈',
            charId: owner.id,
            charName: owner.name,
            purpose: '路人互动',
        },
    } as RequestInit);
    if (!res.ok) return [];

    const arr = parseJsonArray(extractContent(await safeResponseJson(res)));
    const byName = new Map(reactors.map(item => [item.name, item]));
    const used = new Set<string>();
    const out: MomentNpcReaction[] = [];
    for (const item of arr) {
        const record = item as { name?: unknown; action?: unknown; text?: unknown; replyTo?: unknown };
        const name = String(record?.name ?? '').trim();
        const action = String(record?.action ?? '').trim().toLowerCase();
        if (!byName.has(name) || used.has(name)) continue;
        if (action !== 'like' && action !== 'comment') continue;
        const text = String(record?.text ?? '').trim().slice(0, 120);
        if (action === 'comment' && !text) continue;
        used.add(name);
        out.push({
            name,
            action,
            ...(text ? { text } : {}),
            ...(String(record?.replyTo ?? '').trim() ? { replyTo: String(record.replyTo).trim() } : {}),
        });
        if (out.length >= 3) break;
    }
    return out;
}

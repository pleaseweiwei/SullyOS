import { openDB } from './db';

/**
 * 朋友圈数据层。
 * 动态和设置都放 IndexedDB（与其余 App 一致），这里只做最小读写封装，
 * 不引入额外依赖，也不把大段图片塞进 localStorage。
 */

export type MomentAuthorKind = 'user' | 'character' | 'npc';
export type MomentVisibility = 'public' | 'private';
export type MomentPostSource = 'manual' | 'character' | 'npc';

export interface MomentAuthor {
    /** user = 用户本人，character/npc 为对应 id。 */
    id: string;
    name: string;
    avatar: string;
    kind: MomentAuthorKind;
}

export interface MomentLike {
    id: string;
    name: string;
    kind: MomentAuthorKind;
}

export interface MomentComment {
    id: string;
    authorId: string;
    authorName: string;
    authorAvatar: string;
    authorKind: MomentAuthorKind;
    text: string;
    createdAt: number;
    /** 楼中楼：回复的评论 id 与作者名，用于在正文前显示「回复 某某：」。 */
    replyToId?: string;
    replyToName?: string;
}

export interface MomentPost {
    id: string;
    author: MomentAuthor;
    text: string;
    /** 图片使用压缩后的 data URL，最多 9 张。 */
    images: string[];
    location?: string;
    visibility: MomentVisibility;
    createdAt: number;
    updatedAt?: number;
    likes: MomentLike[];
    comments: MomentComment[];
    source: MomentPostSource;
}

export interface MomentImageApiConfig {
    /** OpenAI 兼容接口根地址，例如 https://api.openai.com/v1（也可直接填到 /images/generations）。 */
    baseUrl: string;
    apiKey: string;
    model: string;
    /** 出图尺寸，如 1024x1024。 */
    size: string;
}

/** 角色自动发帖频率。低 = 6~12 小时一条，中 = 2~5 小时，高 = 30~90 分钟。 */
export type MomentPostFrequency = 'off' | 'low' | 'medium' | 'high';

export interface MomentSettings {
    id: 'main';
    /** 朋友圈封面（data URL 或 http(s) 地址）。 */
    cover: string;
    /** AI 配图用的生图接口；未配置时发帖页不显示可用配图。 */
    imageApi?: MomentImageApiConfig;
    /** 每个角色的自动发帖频率，缺省视为关闭。 */
    frequencies?: Record<string, MomentPostFrequency>;
    updatedAt: number;
}

/** 从某个角色生成的路人。归属角色只用来决定用谁的 API、以及展示来源。 */
export interface MomentNpc {
    id: string;
    ownerCharacterId: string;
    ownerCharacterName: string;
    name: string;
    /** 一句话人设与和角色的关系。 */
    persona: string;
    /** AI 生成的头像（data URL），失败时为空。 */
    avatar: string;
    createdAt: number;
}

export interface MomentSettingsPatch {
    cover?: string;
    /** 传 null 表示清空生图配置。 */
    imageApi?: MomentImageApiConfig | null;
    frequencies?: Record<string, MomentPostFrequency>;
}

const STORE_POSTS = 'moment_posts';
const STORE_SETTINGS = 'moment_settings';
const STORE_NPCS = 'moment_npcs';

export const USER_AUTHOR_ID = 'user';

export const newMomentId = (prefix: string): string =>
    `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

export async function listMomentPosts(): Promise<MomentPost[]> {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        if (!db.objectStoreNames.contains(STORE_POSTS)) {
            resolve([]);
            return;
        }
        const request = db.transaction(STORE_POSTS, 'readonly').objectStore(STORE_POSTS).getAll();
        request.onsuccess = () => {
            const posts = (request.result || []) as MomentPost[];
            posts.sort((a, b) => b.createdAt - a.createdAt);
            resolve(posts);
        };
        request.onerror = () => reject(request.error);
    });
}

export async function putMomentPost(post: MomentPost): Promise<void> {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_POSTS, 'readwrite');
        tx.objectStore(STORE_POSTS).put(post);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('朋友圈动态保存失败'));
    });
}

export async function deleteMomentPost(id: string): Promise<void> {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_POSTS, 'readwrite');
        tx.objectStore(STORE_POSTS).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('朋友圈动态删除失败'));
    });
}

/** 删除角色时顺带清掉他/她发过的动态，避免留下点不开的幽灵作者。 */
export async function deleteMomentPostsByAuthor(authorId: string): Promise<void> {
    const db = await openDB();
    if (!db.objectStoreNames.contains(STORE_POSTS)) return;
    await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_POSTS, 'readwrite');
        const store = tx.objectStore(STORE_POSTS);
        const cursorRequest = store.openCursor();
        cursorRequest.onsuccess = () => {
            const cursor = cursorRequest.result;
            if (!cursor) return;
            const post = cursor.value as MomentPost;
            if (post.author?.id === authorId) cursor.delete();
            cursor.continue();
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('朋友圈动态清理失败'));
    });
}

export async function listMomentNpcs(): Promise<MomentNpc[]> {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        if (!db.objectStoreNames.contains(STORE_NPCS)) {
            resolve([]);
            return;
        }
        const request = db.transaction(STORE_NPCS, 'readonly').objectStore(STORE_NPCS).getAll();
        request.onsuccess = () => {
            const npcs = (request.result || []) as MomentNpc[];
            npcs.sort((a, b) => a.createdAt - b.createdAt);
            resolve(npcs);
        };
        request.onerror = () => reject(request.error);
    });
}

export async function putMomentNpc(npc: MomentNpc): Promise<void> {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NPCS, 'readwrite');
        tx.objectStore(STORE_NPCS).put(npc);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('路人生成失败'));
    });
}

export async function deleteMomentNpc(id: string): Promise<void> {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NPCS, 'readwrite');
        tx.objectStore(STORE_NPCS).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('路人删除失败'));
    });
}

export async function loadMomentSettings(): Promise<MomentSettings | null> {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        if (!db.objectStoreNames.contains(STORE_SETTINGS)) {
            resolve(null);
            return;
        }
        const request = db.transaction(STORE_SETTINGS, 'readonly').objectStore(STORE_SETTINGS).get('main');
        request.onsuccess = () => resolve((request.result as MomentSettings | undefined) || null);
        request.onerror = () => reject(request.error);
    });
}

export async function saveMomentSettings(patch: MomentSettingsPatch): Promise<MomentSettings> {
    const db = await openDB();
    const existing = await loadMomentSettings();
    const hasImageApi = Object.prototype.hasOwnProperty.call(patch, 'imageApi');
    const imageApi = hasImageApi ? (patch.imageApi ?? undefined) : existing?.imageApi;
    const frequencies = patch.frequencies ?? existing?.frequencies;
    const settings: MomentSettings = {
        id: 'main',
        cover: patch.cover ?? existing?.cover ?? '',
        ...(imageApi ? { imageApi } : {}),
        ...(frequencies && Object.keys(frequencies).length > 0 ? { frequencies } : {}),
        updatedAt: Date.now(),
    };
    await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_SETTINGS, 'readwrite');
        tx.objectStore(STORE_SETTINGS).put(settings);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('朋友圈设置保存失败'));
    });
    return settings;
}

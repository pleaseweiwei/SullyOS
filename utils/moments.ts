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
    /** 每张图的元信息，按 index 和 images 对应。AI 生成的图才有，手动发的图可以不填。 */
    imageMeta?: MomentImageMeta[];
    location?: string;
    visibility: MomentVisibility;
    createdAt: number;
    updatedAt?: number;
    likes: MomentLike[];
    comments: MomentComment[];
    source: MomentPostSource;
}

/** 单张帖子图片的元信息（AI 生成时带 prompt，方便重绘）。 */
export interface MomentImageMeta {
    /** 对应 images 数组的 index */
    index: number;
    /** 是否 AI 生成的（手动上传的图不需要重绘） */
    isAiGenerated: boolean;
    /** 完整正向 prompt（全局正向 + 角色外观 + 场景描述） */
    prompt?: string;
    /** 原始场景描述 */
    sceneDescription?: string;
    /** 负向提示词 */
    promptNegative?: string;
    /** 全局正向快照 */
    globalPositive?: string;
    /** 角色外观片段 */
    characterAppearance?: string;
    /** 关联的 GalleryImage id（重绘后可以更新帖子图） */
    galleryImageId?: string;
}

/** 角色自动发帖频率。低 = 6~12 小时一条，中 = 2~5 小时，高 = 30~90 分钟。 */
export type MomentPostFrequency = 'off' | 'low' | 'medium' | 'high';

export interface MomentSettings {
    id: 'main';
    /** 朋友圈封面（data URL 或 http(s) 地址）。 */
    cover: string;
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
    /** 固定外观提示词（年龄、发型、五官、体型、常见穿搭）；旧的 NPC 可能没有。 */
    appearancePrompt?: string;
    /** AI 生成的头像（data URL），失败时为空。 */
    avatar: string;
    createdAt: number;
}

/** 关系网的一条连线。ownerCharacterId 决定它属于哪个角色/分组的关系网。 */
export interface MomentRelation {
    id: string;
    ownerCharacterId: string;
    fromId: string;
    fromName: string;
    fromKind: 'character' | 'npc';
    toId: string;
    toName: string;
    toKind: 'character' | 'npc';
    label: string;
    createdAt: number;
    source: 'auto' | 'manual';
}

export interface MomentSettingsPatch {
    cover?: string;
    frequencies?: Record<string, MomentPostFrequency>;
}

const STORE_POSTS = 'moment_posts';
const STORE_SETTINGS = 'moment_settings';
const STORE_NPCS = 'moment_npcs';
const STORE_RELATIONS = 'moment_relations';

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

export async function listMomentRelations(): Promise<MomentRelation[]> {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        if (!db.objectStoreNames.contains(STORE_RELATIONS)) {
            resolve([]);
            return;
        }
        const request = db.transaction(STORE_RELATIONS, 'readonly').objectStore(STORE_RELATIONS).getAll();
        request.onsuccess = () => resolve((request.result || []) as MomentRelation[]);
        request.onerror = () => reject(request.error);
    });
}

export async function putMomentRelation(relation: MomentRelation): Promise<void> {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_RELATIONS, 'readwrite');
        tx.objectStore(STORE_RELATIONS).put(relation);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('关系保存失败'));
    });
}

export async function deleteMomentRelation(id: string): Promise<void> {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_RELATIONS, 'readwrite');
        tx.objectStore(STORE_RELATIONS).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('关系删除失败'));
    });
}

/** 清掉某角色关系网里的自动连线（重新生成前使用），手动连线保留。 */
export async function clearAutoMomentRelations(ownerCharacterId: string): Promise<void> {
    const db = await openDB();
    if (!db.objectStoreNames.contains(STORE_RELATIONS)) return;
    await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_RELATIONS, 'readwrite');
        const store = tx.objectStore(STORE_RELATIONS);
        const cursorRequest = store.openCursor();
        cursorRequest.onsuccess = () => {
            const cursor = cursorRequest.result;
            if (!cursor) return;
            const record = cursor.value as MomentRelation;
            if (record.ownerCharacterId === ownerCharacterId && record.source === 'auto') cursor.delete();
            cursor.continue();
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('关系清理失败'));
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
    const frequencies = patch.frequencies ?? existing?.frequencies;
    const settings: MomentSettings = {
        id: 'main',
        cover: patch.cover ?? existing?.cover ?? '',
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

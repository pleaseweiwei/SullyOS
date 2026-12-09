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

export interface MomentSettings {
    id: 'main';
    /** 朋友圈封面（data URL 或 http(s) 地址）。 */
    cover: string;
    updatedAt: number;
}

const STORE_POSTS = 'moment_posts';
const STORE_SETTINGS = 'moment_settings';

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

export async function saveMomentSettings(cover: string): Promise<MomentSettings> {
    const db = await openDB();
    const settings: MomentSettings = { id: 'main', cover, updatedAt: Date.now() };
    await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_SETTINGS, 'readwrite');
        tx.objectStore(STORE_SETTINGS).put(settings);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('朋友圈设置保存失败'));
    });
    return settings;
}

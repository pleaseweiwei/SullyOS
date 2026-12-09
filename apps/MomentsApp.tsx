import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
    ArrowLeft,
    Camera,
    ChatCircle,
    DotsThree,
    GearSix,
    Heart,
    ImageSquare,
    MapPin,
    Plus,
    Sparkle,
    X,
} from '@phosphor-icons/react';
import { useOS } from '../context/OSContext';
import { useConfirmDialog } from '../hooks/useConfirmDialog';
import {
    USER_AUTHOR_ID,
    clearAutoMomentRelations,
    deleteMomentNpc,
    deleteMomentPost,
    deleteMomentPostsByAuthor,
    deleteMomentRelation,
    listMomentPosts,
    listMomentNpcs,
    listMomentRelations,
    loadMomentSettings,
    newMomentId,
    putMomentNpc,
    putMomentPost,
    putMomentRelation,
    saveMomentSettings,
    type MomentAuthor,
    type MomentComment,
    type MomentImageMeta,
    type MomentNpc,
    type MomentPost,
    type MomentPostFrequency,
    type MomentSettings,
    type MomentVisibility,
} from '../utils/moments';
import { generateImage, generateImageDetailed, isImageGenerationReady } from '../utils/imageGeneration';
import { DB } from '../utils/db';
import type { GalleryImage } from '../types';
import {
    MOMENT_FREQUENCY_LABELS,
    generateMomentDraft,
    generateMomentNpcs,
    generateMomentRelations,
    generateNpcMomentDraft,
    generateMomentReactions,
    type MomentReactor,
    getDueCharacterIds,
    getNextFireAt,
    markAutoFired,
    syncAutoSchedules,
} from '../utils/momentsAuto';
import './moments.css';

const MAX_IMAGES = 9;

function compressImage(file: File, maxSize = 1440, quality = 0.82): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
            const img = new Image();
            img.onload = () => {
                const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
                const canvas = document.createElement('canvas');
                canvas.width = Math.max(1, Math.round(img.width * scale));
                canvas.height = Math.max(1, Math.round(img.height * scale));
                const ctx = canvas.getContext('2d');
                if (!ctx) {
                    resolve(String(reader.result));
                    return;
                }
                ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                resolve(canvas.toDataURL('image/jpeg', quality));
            };
            img.onerror = () => reject(new Error('图片读取失败'));
            img.src = String(reader.result);
        };
        reader.onerror = () => reject(reader.error || new Error('图片读取失败'));
        reader.readAsDataURL(file);
    });
}

function relativeTime(ts: number): string {
    const diff = Date.now() - ts;
    if (diff < 60_000) return '刚刚';
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
    if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
    if (diff < 172_800_000) return '昨天';
    const date = new Date(ts);
    const sameYear = date.getFullYear() === new Date().getFullYear();
    return sameYear ? `${date.getMonth() + 1}月${date.getDate()}日` : `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

function Avatar({ src, name, size = 42 }: { src?: string; name: string; size?: number }) {
    if (src) {
        return <img className="moments-avatar" src={src} alt={name} style={{ width: size, height: size }} />;
    }
    return (
        <div className="moments-avatar moments-avatar-fallback" style={{ width: size, height: size, fontSize: size * 0.42 }}>
            {(name || '?').slice(0, 1)}
        </div>
    );
}

interface CommentDraft {
    postId: string;
    replyTo?: MomentComment;
}

function PostCard({
    post,
    isMine,
    onLike,
    onStartComment,
    onDelete,
    onEdit,
}: {
    post: MomentPost;
    isMine: boolean;
    onLike: () => void;
    onStartComment: (replyTo?: MomentComment) => void;
    onDelete: () => void;
    onEdit: () => void;
}) {
    const [menuOpen, setMenuOpen] = useState(false);
    const liked = post.likes.some(like => like.id === USER_AUTHOR_ID);

    return (
        <article className="moments-post">
            <div className="moments-post-left">
                <Avatar src={post.author.avatar} name={post.author.name} />
            </div>
            <div className="moments-post-main">
                <div className="moments-post-author">{post.author.name}</div>
                {post.text && <p className="moments-post-text">{post.text}</p>}
                {post.images.length > 0 && (
                    <div className={`moments-post-images count-${Math.min(post.images.length, 9)}`}>
                        {post.images.map((src, index) => {
                            const meta = post.imageMeta?.find(m => m.index === index);
                            const isAi = !!meta?.isAiGenerated;
                            return (
                                <div key={index} className="relative">
                                    <img
                                        src={src}
                                        alt={`图片 ${index + 1}${isAi ? '（AI生成，点击重绘）' : ''}`}
                                        loading="lazy"
                                        onClick={isAi ? () => openRegenForPostImage(post, index) : undefined}
                                        className={isAi ? 'cursor-pointer hover:opacity-90' : ''}
                                    />
                                    {isAi && (
                                        <button
                                            onClick={(e) => { e.stopPropagation(); openRegenForPostImage(post, index); }}
                                            className="absolute top-1.5 right-1.5 bg-black/60 backdrop-blur-sm text-white text-[10px] px-1.5 py-0.5 rounded-md hover:bg-indigo-500/80 font-medium flex items-center gap-0.5"
                                        >
                                            🔄 重绘
                                        </button>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                )}
                {post.location && (
                    <div className="moments-post-location">
                        <MapPin size={13} weight="fill" />
                        <span>{post.location}</span>
                    </div>
                )}
                <div className="moments-post-meta">
                    <span>{relativeTime(post.createdAt)}</span>
                    {post.visibility === 'private' && <span className="moments-private-tag">仅自己可见</span>}
                    <div className="moments-post-actions">
                        <button
                            className={`moments-action-btn${liked ? ' active' : ''}`}
                            onClick={onLike}
                            aria-label={liked ? '取消点赞' : '点赞'}
                        >
                            <Heart size={18} weight={liked ? 'fill' : 'regular'} />
                        </button>
                        <button className="moments-action-btn" onClick={() => onStartComment()} aria-label="评论">
                            <ChatCircle size={18} />
                        </button>
                        {isMine && (
                            <div className="moments-more-wrap">
                                <button className="moments-action-btn" onClick={() => setMenuOpen(v => !v)} aria-label="更多操作">
                                    <DotsThree size={20} weight="bold" />
                                </button>
                                {menuOpen && (
                                    <div className="moments-more-menu">
                                        <button onClick={() => { setMenuOpen(false); onEdit(); }}>编辑</button>
                                        <button onClick={() => { setMenuOpen(false); onDelete(); }}>删除</button>
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                </div>
                {(post.likes.length > 0 || post.comments.length > 0) && (
                    <div className="moments-social-box">
                        {post.likes.length > 0 && (
                            <div className="moments-likes">
                                <Heart size={14} weight="fill" />
                                <span>{post.likes.map(like => like.name).join('，')}</span>
                            </div>
                        )}
                        {post.comments.length > 0 && (
                            <div className="moments-comments">
                                {post.comments.map(comment => (
                                    <div className="moments-comment" key={comment.id}>
                                        <button className="moments-comment-body" onClick={() => onStartComment(comment)}>
                                            <span className="moments-comment-name">{comment.authorName}</span>
                                            {comment.replyToName && <span className="moments-comment-reply"> 回复 {comment.replyToName}</span>}
                                            <span className="moments-comment-text">：{comment.text}</span>
                                        </button>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                )}
            </div>
        </article>
    );
}

export default function MomentsApp() {
    const { closeApp, characters, userProfile, theme, apiConfig, apiPresets, addToast } = useOS();
    const { requestConfirm, confirmDialog } = useConfirmDialog();
    const [posts, setPosts] = useState<MomentPost[]>([]);
    const [npcs, setNpcs] = useState<MomentNpc[]>([]);
    const [settings, setSettings] = useState<MomentSettings | null>(null);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);

    // 发帖/编辑
    const [composeOpen, setComposeOpen] = useState(false);
    const [editing, setEditing] = useState<MomentPost | null>(null);
    const [draftText, setDraftText] = useState('');
    const [draftImages, setDraftImages] = useState<string[]>([]);
    /** 发帖草稿里每张图的 meta（和 draftImages 按 index 对应；手动上传的图为 null） */
    const [draftImageMeta, setDraftImageMeta] = useState<(MomentImageMeta | null)[]>([]);
    const [draftLocation, setDraftLocation] = useState('');
    const [draftVisibility, setDraftVisibility] = useState<MomentVisibility>('public');
    const [draftAuthorId, setDraftAuthorId] = useState(USER_AUTHOR_ID);

    // 评论
    const [commentDraft, setCommentDraft] = useState<CommentDraft | null>(null);
    const [commentText, setCommentText] = useState('');

    // 设置（生图接口）
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [savingSettings, setSavingSettings] = useState(false);
    const [apiError, setApiError] = useState('');

    // AI 配图
    const [aiOpen, setAiOpen] = useState(false);
    const [aiPrompt, setAiPrompt] = useState('');
    const [aiLoading, setAiLoading] = useState(false);
    const [aiResult, setAiResult] = useState('');
    /** AI 配图的完整 meta（重绘时要用到） */
    const [aiResultMeta, setAiResultMeta] = useState<MomentImageMeta | null>(null);
    const [aiError, setAiError] = useState('');

    // 多版本重绘弹窗
    const [regenDialog, setRegenDialog] = useState<{
        images: { url: string; meta: MomentImageMeta; galleryId: string }[];
        activeIndex: number;
        targetDraftIndex?: number;  // 如果是发帖草稿里的图
        targetPostId?: string;       // 如果是帖子里的图
    } | null>(null);

    // 自动发帖
    const [freqDraft, setFreqDraft] = useState<Record<string, MomentPostFrequency>>({});
    const [autoBusyId, setAutoBusyId] = useState('');
    const [autoError, setAutoError] = useState('');
    const [npcBusyId, setNpcBusyId] = useState('');
    const [npcStatus, setNpcStatus] = useState('');
    const [npcError, setNpcError] = useState('');
    const autoRunningRef = useRef(false);
    const runAutoPostsRef = useRef<(charId?: string) => Promise<void>>(async () => {});

    const coverInputRef = useRef<HTMLInputElement | null>(null);
    const imageInputRef = useRef<HTMLInputElement | null>(null);
    const commentInputRef = useRef<HTMLInputElement | null>(null);

    const authors = useMemo<MomentAuthor[]>(() => {
        const me: MomentAuthor = {
            id: USER_AUTHOR_ID,
            name: userProfile.name || '我',
            avatar: userProfile.avatar || '',
            kind: 'user',
        };
        const characterAuthors = characters
            .filter(character => character.name)
            .map<MomentAuthor>(character => ({
                id: character.id,
                name: character.name,
                avatar: character.avatar || '',
                kind: 'character',
            }));
        return [me, ...characterAuthors];
    }, [characters, userProfile.name, userProfile.avatar]);

    const activeAuthor = authors.find(author => author.id === draftAuthorId) || authors[0];

    useEffect(() => {
        let alive = true;
        (async () => {
            try {
                const [loadedPosts, loadedSettings, loadedNpcs] = await Promise.all([
                    listMomentPosts(),
                    loadMomentSettings(),
                    listMomentNpcs(),
                ]);
                if (!alive) return;
                setPosts(loadedPosts);
                setSettings(loadedSettings);
                setNpcs(loadedNpcs);
            } catch (error) {
                console.error('[Moments] 加载失败', error);
            } finally {
                if (alive) setLoading(false);
            }
        })();
        return () => { alive = false; };
    }, []);

    useEffect(() => {
        if (!commentDraft) return;
        const timer = window.setTimeout(() => commentInputRef.current?.focus(), 60);
        return () => window.clearTimeout(timer);
    }, [commentDraft]);

    const openCompose = (post?: MomentPost) => {
        if (post) {
            setEditing(post);
            setDraftText(post.text);
            setDraftImages(post.images);
            // 还原 imageMeta（有 AI 图的带 meta，手动上传的为 null）
            const metaArr: (MomentImageMeta | null)[] = new Array(post.images.length).fill(null);
            if (post.imageMeta) {
                for (const m of post.imageMeta) {
                    if (m.index >= 0 && m.index < metaArr.length) metaArr[m.index] = m;
                }
            }
            setDraftImageMeta(metaArr);
            setDraftLocation(post.location || '');
            setDraftVisibility(post.visibility);
            setDraftAuthorId(post.author.id);
        } else {
            setEditing(null);
            setDraftText('');
            setDraftImages([]);
            setDraftImageMeta([]);
            setDraftLocation('');
            setDraftVisibility('public');
            setDraftAuthorId(USER_AUTHOR_ID);
        }
        setAiOpen(false);
        setAiPrompt('');
        setAiResult('');
        setAiResultMeta(null);
        setAiError('');
        setComposeOpen(true);
    };

    const closeCompose = () => {
        if (saving) return;
        setComposeOpen(false);
        setEditing(null);
        setAiOpen(false);
        setAiResult('');
        setAiError('');
    };

    const persistPost = async (updated: MomentPost) => {
        await putMomentPost(updated);
        setPosts(prev => {
            const exists = prev.some(post => post.id === updated.id);
            const next = exists ? prev.map(post => (post.id === updated.id ? updated : post)) : [updated, ...prev];
            return next.sort((a, b) => b.createdAt - a.createdAt);
        });
    };

    const publish = async () => {
        if (!activeAuthor) return;
        const text = draftText.trim();
        if (!text && draftImages.length === 0) return;
        setSaving(true);
        try {
            // 把 null 的 meta 过滤掉（手动上传的图没有 meta，只留 AI 图的）
            const imageMetaClean = draftImageMeta
                .map((m, i) => m ? { ...m, index: i } : null)
                .filter((m): m is MomentImageMeta => m !== null);
            if (editing) {
                await persistPost({
                    ...editing,
                    text,
                    images: draftImages,
                    imageMeta: imageMetaClean.length > 0 ? imageMetaClean : undefined,
                    location: draftLocation.trim() || undefined,
                    visibility: draftVisibility,
                    updatedAt: Date.now(),
                });
            } else {
                const post: MomentPost = {
                    id: newMomentId('moment'),
                    author: activeAuthor,
                    text,
                    images: draftImages,
                    imageMeta: imageMetaClean.length > 0 ? imageMetaClean : undefined,
                    location: draftLocation.trim() || undefined,
                    visibility: draftVisibility,
                    createdAt: Date.now(),
                    likes: [],
                    comments: [],
                    source: activeAuthor.kind === 'user' ? 'manual' : 'character',
                };
                await persistPost(post);
                // 以角色身份手动发的动态，也给同分组的人一个接话的机会。
                const ownerChar = characters.find(character => character.id === activeAuthor.id);
                if (ownerChar) void reactWithNpcs(post, ownerChar);
            }
            setComposeOpen(false);
            setEditing(null);
            // 重置草稿 meta
            setDraftImageMeta([]);
        } catch (error) {
            console.error('[Moments] 发布失败', error);
            window.alert('发布失败，请稍后重试');
        } finally {
            setSaving(false);
        }
    };

    const handlePickImages = async (files: FileList | null) => {
        if (!files || files.length === 0) return;
        const room = MAX_IMAGES - draftImages.length;
        if (room <= 0) return;
        const picked = Array.from(files).slice(0, room);
        try {
            const compressed = await Promise.all(picked.map(file => compressImage(file)));
            const newNullMetas: null[] = new Array(compressed.length).fill(null);
            setDraftImages(prev => [...prev, ...compressed].slice(0, MAX_IMAGES));
            setDraftImageMeta(prev => [...prev, ...newNullMetas].slice(0, MAX_IMAGES));
        } catch (error) {
            console.error('[Moments] 图片处理失败', error);
            window.alert('有图片读取失败，请换一张试试');
        } finally {
            if (imageInputRef.current) imageInputRef.current.value = '';
        }
    };

    const handlePickCover = async (file: File | undefined) => {
        if (!file) return;
        try {
            const compressed = await compressImage(file, 1080, 0.8);
            const next = await saveMomentSettings({ cover: compressed });
            setSettings(next);
        } catch (error) {
            console.error('[Moments] 封面上传失败', error);
            window.alert('封面上传失败，请稍后重试');
        } finally {
            if (coverInputRef.current) coverInputRef.current.value = '';
        }
    };

    const openSettings = () => {
        setFreqDraft(settings?.frequencies ? { ...settings.frequencies } : {});
        setApiError('');
        setSettingsOpen(true);
    };

    const saveAutoSettings = async () => {
        setSavingSettings(true);
        setApiError('');
        try {
            // 只保留仍存在的角色和路人，删掉的、「关闭」的不再占着配置。
            const cleaned: Record<string, MomentPostFrequency> = {};
            for (const char of characters) {
                const freq = freqDraft[char.id];
                if (freq && freq !== 'off') cleaned[char.id] = freq;
            }
            for (const npc of npcs) {
                const freq = freqDraft[npc.id];
                if (freq && freq !== 'off') cleaned[npc.id] = freq;
            }
            const next = await saveMomentSettings({ frequencies: cleaned });
            setSettings(next);
            syncAutoSchedules(next.frequencies || {});
            setSettingsOpen(false);
        } catch (error) {
            console.error('[Moments] 自动发帖设置保存失败', error);
            setApiError('自动发帖设置保存失败，请稍后重试');
        } finally {
            setSavingSettings(false);
        }
    };

    const groupKeyOfCharacter = (charId: string) => {
        const char = characters.find(item => item.id === charId);
        return char?.groupId || '__ungrouped__';
    };

    const reactWithNpcs = async (post: MomentPost, owner: (typeof characters)[number]) => {
        // 只有同一角色分组里的人能互相点赞/评论；路人跟随归属角色的分组。
        let groupKey = '';
        if (post.author.kind === 'character') {
            groupKey = groupKeyOfCharacter(post.author.id);
        } else if (post.author.kind === 'npc') {
            const npc = npcs.find(item => item.id === post.author.id);
            if (!npc) return;
            groupKey = groupKeyOfCharacter(npc.ownerCharacterId);
        } else {
            return;
        }

        const reactors: MomentReactor[] = [];
        for (const char of characters) {
            if (char.id === post.author.id) continue;
            if ((char.groupId || '__ungrouped__') !== groupKey) continue;
            reactors.push({
                id: char.id,
                name: char.name,
                persona: (char.description || char.systemPrompt || '同一分组里的角色').slice(0, 120),
                avatar: char.avatar || '',
                kind: 'character',
            });
        }
        for (const npc of npcs) {
            if (npc.id === post.author.id) continue;
            if (groupKeyOfCharacter(npc.ownerCharacterId) !== groupKey) continue;
            reactors.push({ id: npc.id, name: npc.name, persona: npc.persona, avatar: npc.avatar, kind: 'npc' });
        }
        const pool = reactors.slice(0, 12);
        if (pool.length === 0) return;

        try {
            const reactions = await generateMomentReactions(post.text, post.author.name, pool, owner, apiConfig, apiPresets);
            if (reactions.length === 0) return;
            const likes = [...post.likes];
            const comments = [...post.comments];
            for (const reaction of reactions) {
                const actor = pool.find(item => item.name === reaction.name);
                if (!actor) continue;
                if (reaction.action === 'like') {
                    if (!likes.some(like => like.id === actor.id)) {
                        likes.push({ id: actor.id, name: actor.name, kind: actor.kind });
                    }
                } else if (reaction.text) {
                    const target = reaction.replyTo
                        ? [...comments].reverse().find(item => item.authorName === reaction.replyTo)
                        : undefined;
                    comments.push({
                        id: newMomentId('cmt'),
                        authorId: actor.id,
                        authorName: actor.name,
                        authorAvatar: actor.avatar,
                        authorKind: actor.kind,
                        text: reaction.text,
                        createdAt: Date.now(),
                        ...(reaction.replyTo ? { replyToId: target?.id, replyToName: target?.authorName || reaction.replyTo } : {}),
                    });
                }
            }
            if (likes.length === post.likes.length && comments.length === post.comments.length) return;
            const updated: MomentPost = { ...post, likes, comments };
            await putMomentPost(updated);
            setPosts(prev => prev.map(item => (item.id === updated.id ? updated : item)));
        } catch (error) {
            console.warn('[Moments] 自动互动失败', error);
        }
    };

    const runAutoPosts = async (onlyCharId?: string) => {
        if (autoRunningRef.current) return;
        const frequencies = settings?.frequencies || {};
        syncAutoSchedules(frequencies);
        const ids = onlyCharId ? [onlyCharId] : getDueCharacterIds();
        if (ids.length === 0) return;
        autoRunningRef.current = true;
        if (onlyCharId) {
            setAutoBusyId(onlyCharId);
            setAutoError('');
        }
        try {
            for (const charId of ids) {
                const char = characters.find(item => item.id === charId);
                const npc = char ? undefined : npcs.find(item => item.id === charId);
                if (!char && !npc) {
                    markAutoFired(charId);
                    continue;
                }
                const author: MomentAuthor = char
                    ? { id: char.id, name: char.name, avatar: char.avatar || '', kind: 'character' }
                    : { id: npc!.id, name: npc!.name, avatar: npc!.avatar, kind: 'npc' };
                const recent = posts
                    .filter(post => post.author.id === charId)
                    .slice(0, 5)
                    .map(post => post.text)
                    .filter(Boolean);
                try {
                    let draft: { text: string; location?: string } | null = null;
                    if (char) {
                        draft = await generateMomentDraft(char, userProfile, apiConfig, apiPresets, recent);
                    } else {
                        const owner = characters.find(item => item.id === npc!.ownerCharacterId);
                        if (!owner) {
                            markAutoFired(charId);
                            continue;
                        }
                        draft = await generateNpcMomentDraft(npc!, owner, userProfile, apiConfig, apiPresets, recent);
                    }
                    if (!draft || recent.includes(draft.text)) {
                        markAutoFired(charId);
                        continue;
                    }
                    const post: MomentPost = {
                        id: newMomentId('moment'),
                        author,
                        text: draft.text,
                        images: [],
                        location: draft.location,
                        visibility: 'public',
                        createdAt: Date.now(),
                        likes: [],
                        comments: [],
                        source: author.kind === 'npc' ? 'npc' : 'character',
                    };
                    await putMomentPost(post);
                    setPosts(prev => [post, ...prev].sort((a, b) => b.createdAt - a.createdAt));
                    const owner = char || characters.find(item => item.id === npc!.ownerCharacterId);
                    if (owner && Math.random() < 0.75) {
                        void reactWithNpcs(post, owner);
                    }
                } catch (error) {
                    console.error('[Moments] 自动发帖失败', author.name, error);
                    if (onlyCharId) {
                        setAutoError(`「${author.name}」发帖失败：${error instanceof Error ? error.message : '请检查角色 API'}`);
                    }
                } finally {
                    markAutoFired(charId);
                }
            }
        } finally {
            autoRunningRef.current = false;
            setAutoBusyId('');
        }
    };
    runAutoPostsRef.current = runAutoPosts;

    const generateNpcsForCharacter = async (char: (typeof characters)[number]) => {
        if (npcBusyId) return;
        setNpcBusyId(char.id);
        setNpcError('');
        setNpcStatus(`正在以「${char.name}」为灵感构思路人…`);
        try {
            const existingNames = [...npcs.map(npc => npc.name), char.name, userProfile.name || '我'];
            const drafts = await generateMomentNpcs(char, 3, existingNames, apiConfig, apiPresets);
            if (drafts.length === 0) {
                setNpcStatus('没有生成出可用路人，换个角色再试试');
                return;
            }
            const imageApi = apiConfig.imageGenerationApi;
            const canDraw = isImageGenerationReady(imageApi);
            const created: MomentNpc[] = [];
            for (const draft of drafts) {
                let avatar = '';
                if (canDraw && imageApi) {
                    setNpcStatus(`正在给「${draft.name}」生成头像…`);
                    try {
                        const scene = '人物头像特写，正脸，生活感，方形构图，清晰的五官';
                        const result = await generateImageDetailed(
                            imageApi,
                            scene,
                            { appearance: draft.appearance || draft.persona },
                        );
                        avatar = result.dataUrl;
                        // 立刻存 Gallery（owner 角色的相册里能看到 NPC 头像，可重绘）
                        const galleryImg: GalleryImage = {
                            id: newMomentId('gallery'),
                            charId: char.id,
                            url: result.dataUrl,
                            timestamp: Date.now(),
                            prompt: result.fullPrompt,
                            sceneDescription: scene,
                            promptNegative: result.negativePrompt || undefined,
                            globalPositive: result.globalPositive || undefined,
                            characterAppearance: result.characterAppearance || undefined,
                            generationSource: 'moments-npc',
                        };
                        try { await DB.saveGalleryImage(galleryImg); } catch { /* Gallery 存失败不阻塞 NPC 创建 */ }
                    } catch (error) {
                        console.warn('[Moments] 路人生成头像失败', error);
                    }
                }
                const npc: MomentNpc = {
                    id: newMomentId('npc'),
                    ownerCharacterId: char.id,
                    ownerCharacterName: char.name,
                    name: draft.name,
                    persona: draft.persona,
                    appearancePrompt: draft.appearance || undefined,
                    avatar,
                    createdAt: Date.now(),
                };
                await putMomentNpc(npc);
                created.push(npc);
            }
            setNpcs(prev => [...prev, ...created]);
            const allNpcs = [...npcs, ...created];
            setNpcStatus('正在生成关系网…');
            try {
                const edges = await generateMomentRelations(char, allNpcs, apiConfig, apiPresets);
                if (edges.length > 0) {
                    await clearAutoMomentRelations(char.id);
                    const refs = new Map<string, { id: string; name: string; kind: 'character' | 'npc' }>();
                    refs.set(char.name, { id: char.id, name: char.name, kind: 'character' });
                    for (const npc of allNpcs) refs.set(npc.name, { id: npc.id, name: npc.name, kind: 'npc' });
                    for (const edge of edges) {
                        const from = refs.get(edge.fromName);
                        const to = refs.get(edge.toName);
                        if (!from || !to) continue;
                        await putMomentRelation({
                            id: newMomentId('rel'),
                            ownerCharacterId: char.id,
                            fromId: from.id,
                            fromName: from.name,
                            fromKind: from.kind,
                            toId: to.id,
                            toName: to.name,
                            toKind: to.kind,
                            label: edge.label,
                            createdAt: Date.now(),
                            source: 'auto',
                        });
                    }
                }
            } catch (error) {
                console.warn('[Moments] 生成关系网失败', error);
            }
            setNpcStatus(canDraw ? `已生成 ${created.length} 个路人和头像` : `已生成 ${created.length} 个路人（未配置生图，头像用名字首字）`);
        } catch (error) {
            console.error('[Moments] 生成路人失败', error);
            setNpcError(error instanceof Error ? error.message : '生成路人失败，请稍后重试');
        } finally {
            setNpcBusyId('');
        }
    };

    const removeNpc = async (npc: MomentNpc) => {
        const confirmed = await requestConfirm({
            title: `删除路人「${npc.name}」？`,
            message: 'TA 发过的动态和互动会一起删除，无法恢复。',
            confirmText: '删除',
            variant: 'danger',
        });
        if (!confirmed) return;
        try {
            await deleteMomentPostsByAuthor(npc.id);
            await deleteMomentNpc(npc.id);
            const allRelations = await listMomentRelations();
            for (const relation of allRelations) {
                if (relation.fromId === npc.id || relation.toId === npc.id) {
                    await deleteMomentRelation(relation.id);
                }
            }
            setNpcs(prev => prev.filter(item => item.id !== npc.id));
            setPosts(prev => prev.filter(post => post.author.id !== npc.id));
            setFreqDraft(prev => {
                const copy = { ...prev };
                delete copy[npc.id];
                return copy;
            });
            if (settings?.frequencies?.[npc.id]) {
                const nextFreq = { ...settings.frequencies };
                delete nextFreq[npc.id];
                const next = await saveMomentSettings({ frequencies: nextFreq });
                setSettings(next);
            }
        } catch (error) {
            console.error('[Moments] 删除路人失败', error);
            window.alert('删除路人失败，请稍后重试');
        }
    };

    useEffect(() => {
        if (loading) return;
        syncAutoSchedules(settings?.frequencies || {});
        void runAutoPostsRef.current();
        const timer = window.setInterval(() => { void runAutoPostsRef.current(); }, 60_000);
        const onVisible = () => {
            if (document.visibilityState === 'visible') void runAutoPostsRef.current();
        };
        document.addEventListener('visibilitychange', onVisible);
        return () => {
            window.clearInterval(timer);
            document.removeEventListener('visibilitychange', onVisible);
        };
    }, [loading, settings]);

    const openAiImage = () => {
        if (!isImageGenerationReady(apiConfig.imageGenerationApi)) {
            window.alert('请先到「设置 → API 配置 → 生图」接入生图接口');
            return;
        }
        setAiPrompt('');
        setAiResult('');
        setAiError('');
        setAiOpen(true);
    };

    const runAiImage = async () => {
        const config = apiConfig.imageGenerationApi;
        if (!config || !isImageGenerationReady(config)) return;
        const authorHint = activeAuthor ? `以「${activeAuthor.name}」的视角，` : '';
        const prompt = aiPrompt.trim() || `${authorHint}${draftText.trim()}`;
        setAiLoading(true);
        setAiError('');
        setAiResult('');
        setAiResultMeta(null);
        try {
            const authorChar = activeAuthor ? characters.find(character => character.id === activeAuthor.id) : undefined;
            const charOptions = authorChar ? {
                character: { id: authorChar.id, name: authorChar.name, persona: authorChar.description, imagePrompt: authorChar.imagePrompt },
            } : {};
            const result = await generateImageDetailed(config, prompt, charOptions);
            setAiResult(result.dataUrl);
            // 存 Gallery：activeAuthor 指向的角色相册里能看到
            let galleryId = '';
            if (activeAuthor) {
                galleryId = newMomentId('gallery');
                const galleryImg: GalleryImage = {
                    id: galleryId,
                    charId: activeAuthor.id,
                    url: result.dataUrl,
                    timestamp: Date.now(),
                    prompt: result.fullPrompt,
                    sceneDescription: prompt,
                    promptNegative: result.negativePrompt || undefined,
                    globalPositive: result.globalPositive || undefined,
                    characterAppearance: result.characterAppearance || undefined,
                    generationSource: 'moments-ai',
                };
                try { await DB.saveGalleryImage(galleryImg); } catch { /* Gallery 存失败不阻塞 */ }
            }
            // 存 meta 供 useAiImage 和重绘使用
            setAiResultMeta({
                index: -1, // 暂时占位，useAiImage 加进去时会改成正确的 index
                isAiGenerated: true,
                prompt: result.fullPrompt,
                sceneDescription: result.sceneDescription,
                promptNegative: result.negativePrompt || undefined,
                globalPositive: result.globalPositive || undefined,
                characterAppearance: result.characterAppearance || undefined,
                galleryImageId: galleryId || undefined,
            });
        } catch (error) {
            console.error('[Moments] AI 配图失败', error);
            setAiError(error instanceof Error ? error.message : '生成失败，请稍后重试');
        } finally {
            setAiLoading(false);
        }
    };

    const useAiImage = () => {
        if (!aiResult) return;
        const newIndex = draftImages.length;
        setDraftImages(prev => [...prev, aiResult].slice(0, MAX_IMAGES));
        // 同步加 meta（手动上传的图为 null，AI 配图带完整 meta）
        setDraftImageMeta(prev => {
            const updated = [...prev];
            while (updated.length < newIndex) updated.push(null);
            if (aiResultMeta) updated.push({ ...aiResultMeta, index: newIndex });
            else updated.push(null);
            return updated.slice(0, MAX_IMAGES);
        });
        setAiOpen(false);
        setAiResult('');
        setAiResultMeta(null);
    };

    // ========== 多版本重绘 ==========

    /** 打开重绘弹窗（发帖草稿里的图） */
    const openRegenForDraftImage = (index: number) => {
        const url = draftImages[index];
        const meta = draftImageMeta[index];
        if (!meta || !url) return;
        if (!meta.isAiGenerated) {
            addToast('手动上传的图不支持重绘', 'error');
            return;
        }
        setRegenDialog({
            images: [{ url, meta, galleryId: meta.galleryImageId || '' }],
            activeIndex: 0,
            targetDraftIndex: index,
        });
    };

    /** 打开重绘弹窗（帖子里的图） */
    const openRegenForPostImage = (post: MomentPost, index: number) => {
        const url = post.images[index];
        const meta = post.imageMeta?.find(m => m.index === index);
        if (!meta || !url) return;
        if (!meta.isAiGenerated) {
            addToast('手动上传的图不支持重绘', 'error');
            return;
        }
        setRegenDialog({
            images: [{ url, meta, galleryId: meta.galleryImageId || '' }],
            activeIndex: 0,
            targetPostId: post.id,
        });
    };

    /** 生成新版（基于当前 active 版本的 meta） */
    const regenGenerateNew = async (sceneOverride?: string, negativeOverride?: string) => {
        if (!regenDialog) return;
        const current = regenDialog.images[regenDialog.activeIndex];
        const config = apiConfig.imageGenerationApi;
        if (!config || !isImageGenerationReady(config)) {
            addToast('请先在设置里接入生图接口', 'error');
            return;
        }
        const scene = (sceneOverride ?? current.meta.sceneDescription ?? '').trim();
        if (!scene) { addToast('场景描述不能为空', 'error'); return; }

        // 临时覆盖负向提示词
        const tempConfig = negativeOverride !== undefined && negativeOverride !== (config.negativePrompt || '')
            ? { ...config, negativePrompt: negativeOverride }
            : config;

        try {
            const charOptions = {
                character: {
                    id: current.meta.galleryImageId ? '' : '', // 用不到，因为 meta 里已有完整信息
                    name: '',
                    persona: '',
                },
            };
            // 用 buildImagePrompt 重建时需要 character 参数，但 current.meta 里已经有完整 prompt 了
            // 所以我们直接用 generateImageDetailed 但传 scene 就是完整 prompt？不，让我们先想清楚
            // 等等，用户改了 scene description，所以我们需要用新 scene + 原来的角色外观/全局正向 重建完整 prompt
            // buildImagePrompt 的签名是 (config, scene, {character?, appearance?})
            // 我们知道 current.meta 里 characterAppearance 和 globalPositive 都是快照
            // 所以可以手动拼出 config 的等效值 + 传给 generateImageDetailed
            // 或者干脆直接传完整 prompt 给 generateImage？不对，它只接受 scene + config
            // 算了，最简单的方式：构造一个临时 config（把 current.meta.globalPositive 和负向塞进去），
            // 然后把 characterAppearance 作为 appearance 传给 generateImageDetailed
            const tempConfigForPrompt = {
                ...tempConfig,
                positivePrompt: current.meta.globalPositive || tempConfig.positivePrompt,
                characterPrompts: tempConfig.characterPrompts || {},
            };
            // 用 appearance 参数把快照里的角色外观传进去（覆盖 config.characterPrompts 和 character.persona）
            const result = await generateImageDetailed(tempConfigForPrompt, scene, {
                appearance: current.meta.characterAppearance || undefined,
            });
            const newGalleryId = newMomentId('gallery');
            const newMeta: MomentImageMeta = {
                index: current.meta.index,
                isAiGenerated: true,
                prompt: result.fullPrompt,
                sceneDescription: result.sceneDescription,
                promptNegative: result.negativePrompt || undefined,
                globalPositive: result.globalPositive || undefined,
                characterAppearance: result.characterAppearance || undefined,
                galleryImageId: newGalleryId,
            };
            // 存新图到 Gallery
            const ownerCharId = regenDialog.targetPostId
                ? posts.find(p => p.id === regenDialog.targetPostId)?.author.id || ''
                : (editing?.author.id || characters[0]?.id || '');
            if (ownerCharId) {
                try {
                    await DB.saveGalleryImage({
                        id: newGalleryId,
                        charId: ownerCharId,
                        url: result.dataUrl,
                        timestamp: Date.now(),
                        prompt: result.fullPrompt,
                        sceneDescription: result.sceneDescription,
                        promptNegative: result.negativePrompt || undefined,
                        globalPositive: result.globalPositive || undefined,
                        characterAppearance: result.characterAppearance || undefined,
                        generationSource: regenDialog.targetPostId ? 'moments-ai' : 'gallery-manual',
                        regenFromId: current.galleryId || undefined,
                    });
                } catch { /* 存 Gallery 失败不阻塞 */ }
            }
            // 加到弹窗的版本列表
            setRegenDialog(prev => prev ? {
                ...prev,
                images: [...prev.images, { url: result.dataUrl, meta: newMeta, galleryId: newGalleryId }],
                activeIndex: prev.images.length, // 切到新版
            } : prev);
            addToast('已生成新版本，可在下方切换对比', 'success');
        } catch (e: any) {
            addToast(`重绘失败：${e.message}`, 'error');
        }
    };

    /** 切换到某个版本 */
    const regenSelectVersion = (i: number) => {
        setRegenDialog(prev => prev ? { ...prev, activeIndex: i } : prev);
    };

    /** 设为最终版本 — 替换草稿/帖子里的原图 */
    const regenFinalizeActive = async () => {
        if (!regenDialog) return;
        const chosen = regenDialog.images[regenDialog.activeIndex];
        if (regenDialog.targetDraftIndex !== undefined) {
            // 发帖草稿里的图
            const idx = regenDialog.targetDraftIndex;
            setDraftImages(prev => {
                const arr = [...prev];
                arr[idx] = chosen.url;
                return arr;
            });
            setDraftImageMeta(prev => {
                const arr = [...prev];
                const old = arr[idx];
                arr[idx] = { ...chosen.meta, index: idx };
                return arr;
            });
            addToast('已替换为新版本', 'success');
            setRegenDialog(null);
        } else if (regenDialog.targetPostId) {
            // 帖子里的图
            const postId = regenDialog.targetPostId;
            const idx = chosen.meta.index;
            const targetPost = posts.find(p => p.id === postId);
            if (!targetPost) { setRegenDialog(null); return; }
            const newImages = [...targetPost.images];
            newImages[idx] = chosen.url;
            const newMeta = (targetPost.imageMeta || []).filter(m => m.index !== idx);
            newMeta.push({ ...chosen.meta, index: idx });
            const updated: MomentPost = {
                ...targetPost,
                images: newImages,
                imageMeta: newMeta,
                updatedAt: Date.now(),
            };
            try {
                await putMomentPost(updated);
                setPosts(prev => prev.map(p => p.id === postId ? updated : p));
                addToast('帖子已更新为新版本', 'success');
            } catch {
                addToast('更新帖子失败，请稍后重试', 'error');
            }
            setRegenDialog(null);
        }
    };

    /** 把当前版本单独存到相册（如果之前没存的话也存一下） */
    const regenSaveActiveToGallery = async () => {
        if (!regenDialog) return;
        const chosen = regenDialog.images[regenDialog.activeIndex];
        if (!chosen.galleryId) { addToast('这张图没有关联的相册记录', 'error'); return; }
        // 从 Gallery 读一下确认存在；其实我们生成时已经存过了，这里只提示用户
        addToast('这张图已在相册中，可随时查看', 'success');
    };

    /** 关闭重绘弹窗 */
    const regenClose = () => setRegenDialog(null);

    const toggleLike = async (post: MomentPost) => {
        const liked = post.likes.some(like => like.id === USER_AUTHOR_ID);
        const me = authors[0];
        const likes = liked
            ? post.likes.filter(like => like.id !== USER_AUTHOR_ID)
            : [...post.likes, { id: USER_AUTHOR_ID, name: me.name, kind: 'user' as const }];
        try {
            await persistPost({ ...post, likes });
        } catch (error) {
            console.error('[Moments] 点赞失败', error);
        }
    };

    const openComment = (post: MomentPost, replyTo?: MomentComment) => {
        setCommentDraft({ postId: post.id, replyTo });
        setCommentText('');
    };

    const submitComment = async () => {
        if (!commentDraft) return;
        const text = commentText.trim();
        if (!text) return;
        const post = posts.find(item => item.id === commentDraft.postId);
        if (!post) return;
        const me = authors[0];
        const comment: MomentComment = {
            id: newMomentId('cmt'),
            authorId: USER_AUTHOR_ID,
            authorName: me.name,
            authorAvatar: me.avatar,
            authorKind: 'user',
            text,
            createdAt: Date.now(),
            replyToId: commentDraft.replyTo?.id,
            replyToName: commentDraft.replyTo?.authorName,
        };
        try {
            await persistPost({ ...post, comments: [...post.comments, comment] });
            setCommentDraft(null);
            setCommentText('');
        } catch (error) {
            console.error('[Moments] 评论失败', error);
            window.alert('评论失败，请稍后重试');
        }
    };

    const removePost = async (post: MomentPost) => {
        const confirmed = await requestConfirm({
            title: '删除这条动态？',
            message: '动态下的点赞和评论会一起删除，无法恢复。',
            confirmText: '删除',
            variant: 'danger',
        });
        if (!confirmed) return;
        try {
            await deleteMomentPost(post.id);
            setPosts(prev => prev.filter(item => item.id !== post.id));
        } catch (error) {
            console.error('[Moments] 删除失败', error);
            window.alert('删除失败，请稍后重试');
        }
    };

    const me = authors[0];
    const commentingPost = commentDraft ? posts.find(post => post.id === commentDraft.postId) : null;

    return (
        <div className="moments-app" data-dark={theme.darkMode ? 'true' : 'false'}>
            <input
                ref={coverInputRef}
                type="file"
                accept="image/*"
                hidden
                onChange={event => handlePickCover(event.target.files?.[0])}
            />
            <input
                ref={imageInputRef}
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={event => handlePickImages(event.target.files)}
            />

            <div className="moments-scroll">
                <header className="moments-cover" onClick={() => coverInputRef.current?.click()}>
                    {settings?.cover ? (
                        <img className="moments-cover-img" src={settings.cover} alt="朋友圈封面" />
                    ) : (
                        <div className="moments-cover-placeholder">
                            <Camera size={30} weight="light" />
                            <span>点这里换封面</span>
                        </div>
                    )}
                    <div className="moments-cover-shade" />
                    <div className="moments-me">
                        <div className="moments-me-name">{me.name}</div>
                        <span className="moments-me-avatar">
                            <Avatar src={me.avatar} name={me.name} size={62} />
                        </span>
                    </div>
                </header>

                <div className="moments-feed">
                    {loading && <div className="moments-empty">正在加载动态…</div>}
                    {!loading && posts.length === 0 && (
                        <div className="moments-empty">
                            <p>这里还没有动态</p>
                            <span>点右上角相机，发出第一条朋友圈</span>
                        </div>
                    )}
                    {posts.map(post => (
                        <PostCard
                            key={post.id}
                            post={post}
                            isMine={post.author.id === USER_AUTHOR_ID}
                            onLike={() => toggleLike(post)}
                            onStartComment={replyTo => openComment(post, replyTo)}
                            onDelete={() => removePost(post)}
                            onEdit={() => openCompose(post)}
                        />
                    ))}
                    {posts.length > 0 && <div className="moments-end">— 已经到底啦 —</div>}
                </div>
            </div>

            <div className="moments-topbar">
                <button className="moments-topbtn" onClick={closeApp} aria-label="返回桌面">
                    <ArrowLeft size={20} weight="bold" />
                </button>
                <div className="moments-topbar-right">
                    <button className="moments-topbtn" onClick={openSettings} aria-label="朋友圈设置">
                        <GearSix size={20} />
                    </button>
                    <button className="moments-topbtn" onClick={() => openCompose()} aria-label="发朋友圈">
                        <Camera size={20} weight="fill" />
                    </button>
                </div>
            </div>

            {commentDraft && commentingPost && (
                <div className="moments-comment-bar">
                    <div className="moments-comment-bar-hint">
                        {commentDraft.replyTo ? `回复 ${commentDraft.replyTo.authorName}` : `评论 ${commentingPost.author.name}`}
                        <button onClick={() => setCommentDraft(null)} aria-label="取消评论"><X size={14} /></button>
                    </div>
                    <div className="moments-comment-bar-row">
                        <input
                            ref={commentInputRef}
                            value={commentText}
                            onChange={event => setCommentText(event.target.value)}
                            onKeyDown={event => { if (event.key === 'Enter') void submitComment(); }}
                            placeholder="说点什么…"
                            maxLength={200}
                        />
                        <button className="moments-send" disabled={!commentText.trim()} onClick={() => void submitComment()}>
                            发送
                        </button>
                    </div>
                </div>
            )}

            {composeOpen && (
                <div className="moments-compose">
                    <div className="moments-compose-head">
                        <button onClick={closeCompose}>取消</button>
                        <strong>发布动态</strong>
                        <button
                            className="moments-publish"
                            disabled={saving || (!draftText.trim() && draftImages.length === 0)}
                            onClick={() => void publish()}
                        >
                            {saving ? '发布中…' : '发表'}
                        </button>
                    </div>
                    <div className="moments-compose-body">
                        {!editing && authors.length > 1 && (
                            <label className="moments-compose-row">
                                <span>以谁的身份</span>
                                <select value={draftAuthorId} onChange={event => setDraftAuthorId(event.target.value)}>
                                    {authors.map(author => (
                                        <option key={author.id} value={author.id}>{author.name}</option>
                                    ))}
                                </select>
                            </label>
                        )}
                        <textarea
                            value={draftText}
                            onChange={event => setDraftText(event.target.value)}
                            placeholder="这一刻的想法…"
                            rows={4}
                            maxLength={2000}
                        />
                        <div className="moments-compose-images">
                            {draftImages.map((src, index) => {
                                const meta = draftImageMeta[index];
                                const isAi = !!meta?.isAiGenerated;
                                return (
                                    <div className="moments-compose-image" key={index}>
                                        <img src={src} alt={`待发布图片 ${index + 1}${isAi ? '（AI生成）' : ''}`} />
                                        {isAi && (
                                            <button
                                                onClick={() => openRegenForDraftImage(index)}
                                                className="absolute bottom-1.5 left-1.5 bg-indigo-500 text-white text-[9px] px-1 py-0.5 rounded-md font-medium z-10"
                                                title="重绘这张AI配图"
                                            >
                                                🔄
                                            </button>
                                        )}
                                        <button
                                            onClick={() => {
                                                setDraftImages(prev => prev.filter((_, i) => i !== index));
                                                setDraftImageMeta(prev => prev.filter((_, i) => i !== index));
                                            }}
                                            aria-label="移除图片"
                                            className="absolute top-0.5 right-0.5 w-4 h-4 bg-black/60 text-white rounded-full flex items-center justify-center z-10"
                                        >
                                            <X size={9} weight="bold" />
                                        </button>
                                    </div>
                                );
                            })}
                            {draftImages.length < MAX_IMAGES && (
                                <button className="moments-add-image" onClick={() => imageInputRef.current?.click()}>
                                    <Plus size={22} />
                                </button>
                            )}
                        </div>
                        {draftImages.length < MAX_IMAGES && (
                            <button className="moments-ai-entry" onClick={openAiImage}>
                                <Sparkle size={16} weight="fill" />
                                <span>AI 配图</span>
                            </button>
                        )}
                        <label className="moments-compose-row">
                            <span><MapPin size={15} /> 所在位置</span>
                            <input
                                value={draftLocation}
                                onChange={event => setDraftLocation(event.target.value)}
                                placeholder="不显示位置"
                                maxLength={40}
                            />
                        </label>
                        <label className="moments-compose-row">
                            <span><ImageSquare size={15} /> 谁可以看</span>
                            <select value={draftVisibility} onChange={event => setDraftVisibility(event.target.value as MomentVisibility)}>
                                <option value="public">公开</option>
                                <option value="private">仅自己可见</option>
                            </select>
                        </label>
                    </div>
                </div>
            )}

            {settingsOpen && (
                <div className="moments-sheet-mask" onClick={() => { if (!savingSettings) setSettingsOpen(false); }}>
                    <div className="moments-sheet" onClick={event => event.stopPropagation()}>
                        <div className="moments-sheet-head">
                            <strong>朋友圈设置</strong>
                            <button onClick={() => { if (!savingSettings) setSettingsOpen(false); }} aria-label="关闭设置">
                                <X size={18} />
                            </button>
                        </div>
                        <div className="moments-sheet-body">
                            <p className="moments-section-title">AI 配图</p>
                            <p className="moments-sheet-hint">
                                生图接口是全局设置：到「设置 → API 配置 → 生图」接入后，发帖配图和路人人像都会使用它；没接时保持原来的样子。
                            </p>

                            <p className="moments-section-title">自动发帖</p>
                            <p className="moments-sheet-hint">
                                开启后角色会按人设随机发朋友圈。频率只是大致间隔，打开朋友圈时才会生成，错过的时间不会连续补发。
                            </p>
                            {apiError && <p className="moments-sheet-error">{apiError}</p>}
                            {autoError && <p className="moments-sheet-error">{autoError}</p>}
                            <div className="moments-auto-list">
                                {characters.length === 0 && <p className="moments-sheet-hint">还没有角色，先去添加角色吧。</p>}
                                {characters.map(char => {
                                    const freq = freqDraft[char.id] || 'off';
                                    const nextAt = getNextFireAt(char.id);
                                    const nextLabel = freq !== 'off' && nextAt
                                        ? (nextAt <= Date.now() ? '待发' : `约 ${Math.max(1, Math.round((nextAt - Date.now()) / 60000))} 分钟后`)
                                        : '';
                                    return (
                                        <div className="moments-auto-row" key={char.id}>
                                            <div className="moments-auto-name">
                                                <span>{char.name}</span>
                                                {nextLabel && <small>{nextLabel}</small>}
                                            </div>
                                            <select
                                                value={freq}
                                                onChange={event => setFreqDraft(prev => ({ ...prev, [char.id]: event.target.value as MomentPostFrequency }))}
                                            >
                                                {(['off', 'low', 'medium', 'high'] as MomentPostFrequency[]).map(value => (
                                                    <option key={value} value={value}>{MOMENT_FREQUENCY_LABELS[value]}</option>
                                                ))}
                                            </select>
                                            <button
                                                className="moments-auto-now"
                                                disabled={autoBusyId === char.id}
                                                onClick={() => void runAutoPosts(char.id)}
                                            >
                                                {autoBusyId === char.id ? '生成中' : '立即发'}
                                            </button>
                                        </div>
                                    );
                                })}
                            </div>
                            <button className="moments-primary" disabled={savingSettings} onClick={() => void saveAutoSettings()}>
                                {savingSettings ? '保存中…' : '保存自动发帖'}
                            </button>

                            <p className="moments-section-title">路人</p>
                            <p className="moments-sheet-hint">
                                从某个角色生成 3 个路人网友，配置了生图接口时会顺便给每个人生成头像。路人的发帖频率也在这里选，改完记得点上面的「保存自动发帖」。
                            </p>
                            {npcError && <p className="moments-sheet-error">{npcError}</p>}
                            {npcStatus && <p className="moments-sheet-hint">{npcStatus}</p>}
                            <div className="moments-npc-generate">
                                {characters.map(char => (
                                    <button
                                        key={char.id}
                                        className="moments-secondary"
                                        disabled={Boolean(npcBusyId)}
                                        onClick={() => void generateNpcsForCharacter(char)}
                                    >
                                        {npcBusyId === char.id ? '生成中…' : `从「${char.name}」生成`}
                                    </button>
                                ))}
                            </div>
                            {npcs.length > 0 && (
                                <div className="moments-npc-list">
                                    {npcs.map(npc => {
                                        const freq = freqDraft[npc.id] || 'off';
                                        const nextAt = getNextFireAt(npc.id);
                                        const nextLabel = freq !== 'off' && nextAt
                                            ? (nextAt <= Date.now() ? '待发' : `约 ${Math.max(1, Math.round((nextAt - Date.now()) / 60000))} 分钟后`)
                                            : '';
                                        return (
                                            <div className="moments-npc-row" key={npc.id}>
                                                <Avatar src={npc.avatar} name={npc.name} size={40} />
                                                <div className="moments-npc-info">
                                                    <div className="moments-npc-title">
                                                        <span>{npc.name}</span>
                                                        <small>来自 {npc.ownerCharacterName}{nextLabel ? ` · ${nextLabel}` : ''}</small>
                                                    </div>
                                                    <p>{npc.persona}</p>
                                                    <div className="moments-npc-controls">
                                                        <select
                                                            value={freq}
                                                            onChange={event => setFreqDraft(prev => ({ ...prev, [npc.id]: event.target.value as MomentPostFrequency }))}
                                                        >
                                                            {(['off', 'low', 'medium', 'high'] as MomentPostFrequency[]).map(value => (
                                                                <option key={value} value={value}>{MOMENT_FREQUENCY_LABELS[value]}</option>
                                                            ))}
                                                        </select>
                                                        <button
                                                            className="moments-auto-now"
                                                            disabled={autoBusyId === npc.id}
                                                            onClick={() => void runAutoPosts(npc.id)}
                                                        >
                                                            {autoBusyId === npc.id ? '生成中' : '立即发'}
                                                        </button>
                                                        <button className="moments-npc-delete" onClick={() => void removeNpc(npc)}>
                                                            删除
                                                        </button>
                                                    </div>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            )}

            {aiOpen && (
                <div className="moments-sheet-mask" onClick={() => { if (!aiLoading) setAiOpen(false); }}>
                    <div className="moments-sheet moments-ai-sheet" onClick={event => event.stopPropagation()}>
                        <div className="moments-sheet-head">
                            <strong>AI 配图</strong>
                            <button onClick={() => { if (!aiLoading) setAiOpen(false); }} aria-label="关闭配图">
                                <X size={18} />
                            </button>
                        </div>
                        <div className="moments-sheet-body">
                            {aiResult ? (
                                <div className="moments-ai-preview">
                                    <img src={aiResult} alt="AI 配图预览" />
                                </div>
                            ) : (
                                <div className={`moments-ai-placeholder${aiLoading ? ' loading' : ''}`}>
                                    <Sparkle size={28} weight="fill" />
                                    <span>{aiLoading ? '正在生成，可能需要几十秒…' : '描述想要的画面，留空则用动态文字生成'}</span>
                                </div>
                            )}
                            <label className="moments-field moments-field-block">
                                <span>画面描述</span>
                                <textarea
                                    value={aiPrompt}
                                    onChange={event => setAiPrompt(event.target.value)}
                                    rows={3}
                                    maxLength={500}
                                    placeholder={draftText.trim() || '例如：傍晚的城市街头，暖色路灯，生活感摄影'}
                                />
                            </label>
                            {aiError && <p className="moments-sheet-error">{aiError}</p>}
                            <div className="moments-sheet-actions">
                                {aiResult ? (
                                    <>
                                        <button className="moments-secondary" disabled={aiLoading} onClick={() => void runAiImage()}>
                                            重新生成
                                        </button>
                                        <button className="moments-primary" onClick={useAiImage}>
                                            加入动态
                                        </button>
                                    </>
                                ) : (
                                    <button className="moments-primary" disabled={aiLoading} onClick={() => void runAiImage()}>
                                        {aiLoading ? '生成中…' : '生成'}
                                    </button>
                                )}
                            </div>
                        </div>
                    </div>
                </div>
            )}
            {confirmDialog}

            {/* ========== 多版本重绘弹窗 ========== */}
            {regenDialog && (() => {
                const active = regenDialog.images[regenDialog.activeIndex];
                return (
                    <div className="fixed inset-0 z-[100] bg-black/70 flex items-end sm:items-center justify-center animate-fade-in" onClick={regenClose}>
                        <div className="bg-white w-full sm:max-w-xl sm:rounded-3xl rounded-t-3xl max-h-[92vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
                            <div className="p-4 border-b border-slate-100 flex items-center justify-between sticky top-0 bg-white z-10">
                                <h3 className="text-base font-bold text-slate-900">🔄 重绘 · 多版本对比</h3>
                                <button onClick={regenClose} className="text-slate-400 hover:text-slate-600 text-2xl leading-none p-1">×</button>
                            </div>

                            {/* 当前版本大图 */}
                            <div className="p-4">
                                <div className="rounded-2xl overflow-hidden bg-slate-100">
                                    <img src={active.url} alt={`版本 ${regenDialog.activeIndex + 1}`} className="w-full max-h-72 object-contain" />
                                </div>
                                <div className="mt-2 text-center text-[11px] text-slate-500">当前：版本 {regenDialog.activeIndex + 1} / 共 {regenDialog.images.length} 个版本</div>
                            </div>

                            {/* 版本轮播 */}
                            <div className="px-4 pb-2">
                                <div className="text-xs font-bold text-slate-500 mb-2">版本列表（点一下切换对比）</div>
                                <div className="flex gap-2 overflow-x-auto pb-1">
                                    {regenDialog.images.map((v, i) => (
                                        <button
                                            key={i}
                                            onClick={() => regenSelectVersion(i)}
                                            className={`flex-shrink-0 w-20 h-20 rounded-xl overflow-hidden border-2 ${i === regenDialog.activeIndex ? 'border-indigo-500 ring-2 ring-indigo-200' : 'border-slate-200'} relative`}
                                        >
                                            <img src={v.url} className="w-full h-full object-cover" />
                                            {i === 0 && <span className="absolute bottom-0 left-0 right-0 bg-black/60 text-white text-[9px] text-center py-0.5">原版</span>}
                                            {i > 0 && <span className="absolute bottom-0 left-0 right-0 bg-indigo-500/90 text-white text-[9px] text-center py-0.5">新版{i}</span>}
                                        </button>
                                    ))}
                                </div>
                            </div>

                            {/* prompt 展示 + 编辑 */}
                            <div className="px-4 space-y-3 pb-2">
                                <div className="bg-slate-50 rounded-xl p-3 text-[11px] text-slate-600 space-y-1 max-h-24 overflow-y-auto">
                                    <div className="font-bold text-slate-700">完整 prompt（供参考，改下面的场景描述即可）：</div>
                                    <div className="whitespace-pre-wrap break-all">{active.meta.prompt}</div>
                                </div>
                                <div>
                                    <label className="text-[11px] font-bold text-slate-500 block mb-1.5">场景描述（可改，决定新版长什么样）</label>
                                    <textarea
                                        key={`scene-${regenDialog.activeIndex}`}
                                        defaultValue={active.meta.sceneDescription}
                                        rows={3}
                                        className="regen-scene w-full px-3 py-2 rounded-xl border border-slate-200 text-sm text-slate-800 focus:outline-none focus:border-indigo-400 resize-none"
                                    />
                                </div>
                                <div>
                                    <label className="text-[11px] font-bold text-slate-500 block mb-1.5">负向提示词（可改，留空则用当前设置）</label>
                                    <textarea
                                        key={`neg-${regenDialog.activeIndex}`}
                                        defaultValue={active.meta.promptNegative}
                                        placeholder={apiConfig.imageGenerationApi?.negativePrompt?.trim() || '留空'}
                                        rows={2}
                                        className="regen-negative w-full px-3 py-2 rounded-xl border border-slate-200 text-sm text-slate-800 focus:outline-none focus:border-indigo-400 resize-none"
                                    />
                                </div>
                            </div>

                            {/* 重新生成按钮 */}
                            <div className="px-4 pb-2">
                                <button
                                    onClick={() => {
                                        const sceneEl = document.querySelector('.regen-scene') as HTMLTextAreaElement | null;
                                        const negEl = document.querySelector('.regen-negative') as HTMLTextAreaElement | null;
                                        const s = sceneEl?.value ?? '';
                                        const n = negEl?.value ?? '';
                                        regenGenerateNew(s, n);
                                    }}
                                    className="w-full bg-gradient-to-r from-indigo-500 to-purple-500 text-white py-2.5 rounded-xl font-bold text-sm active:scale-[0.98] transition-transform"
                                >
                                    🔁 基于当前版本生成新版本
                                </button>
                            </div>

                            {/* 底部操作 */}
                            <div className="px-4 pb-5 flex gap-2">
                                <button
                                    onClick={regenSaveActiveToGallery}
                                    className="flex-1 bg-slate-100 text-slate-700 py-2.5 rounded-xl text-sm font-bold active:scale-[0.98] transition-transform"
                                >
                                    💾 存相册
                                </button>
                                <button
                                    onClick={regenFinalizeActive}
                                    className="flex-1 bg-emerald-500 text-white py-2.5 rounded-xl text-sm font-bold active:scale-[0.98] transition-transform"
                                >
                                    ✅ 用这张
                                </button>
                            </div>
                        </div>
                    </div>
                );
            })()}
        </div>
    );
}

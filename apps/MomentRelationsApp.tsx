import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ArrowsClockwise, Plus, Trash } from '@phosphor-icons/react';
import { useOS } from '../context/OSContext';
import { useConfirmDialog } from '../hooks/useConfirmDialog';
import {
    clearAutoMomentRelations,
    deleteMomentRelation,
    listMomentNpcs,
    listMomentRelations,
    newMomentId,
    putMomentRelation,
    type MomentNpc,
    type MomentRelation,
} from '../utils/moments';
import { generateMomentRelations } from '../utils/momentsAuto';
import './momentRelations.css';

interface GraphNode {
    id: string;
    name: string;
    kind: 'character' | 'npc';
}

const VIEW = 320;
const CENTER = VIEW / 2;
const RADIUS = 116;

export default function MomentRelationsApp() {
    const { closeApp, characters, theme, apiConfig, apiPresets } = useOS();
    const { requestConfirm, confirmDialog } = useConfirmDialog();
    const [relations, setRelations] = useState<MomentRelation[]>([]);
    const [npcs, setNpcs] = useState<MomentNpc[]>([]);
    const [ownerId, setOwnerId] = useState('');
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [fromId, setFromId] = useState('');
    const [toId, setToId] = useState('');
    const [label, setLabel] = useState('');

    useEffect(() => {
        let alive = true;
        (async () => {
            try {
                const [loadedRelations, loadedNpcs] = await Promise.all([listMomentRelations(), listMomentNpcs()]);
                if (!alive) return;
                setRelations(loadedRelations);
                setNpcs(loadedNpcs);
                const firstOwner = characters.find(char => loadedNpcs.some(npc => npc.ownerCharacterId === char.id));
                setOwnerId(firstOwner?.id || characters[0]?.id || '');
            } catch (err) {
                console.error('[Relations] 加载失败', err);
            } finally {
                if (alive) setLoading(false);
            }
        })();
        return () => { alive = false; };
    }, [characters]);

    const owner = characters.find(char => char.id === ownerId);
    const ownerNpcs = useMemo(() => npcs.filter(npc => npc.ownerCharacterId === ownerId), [npcs, ownerId]);
    const ownerRelations = useMemo(
        () => relations.filter(relation => relation.ownerCharacterId === ownerId),
        [relations, ownerId],
    );

    const nodes = useMemo<GraphNode[]>(() => {
        if (!owner) return [];
        return [
            { id: owner.id, name: owner.name, kind: 'character' as const },
            ...ownerNpcs.map(npc => ({ id: npc.id, name: npc.name, kind: 'npc' as const })),
        ];
    }, [owner, ownerNpcs]);

    const positions = useMemo(() => {
        const map = new Map<string, { x: number; y: number }>();
        nodes.forEach((node, index) => {
            if (nodes.length === 1) {
                map.set(node.id, { x: CENTER, y: CENTER });
                return;
            }
            const angle = (Math.PI * 2 * index) / nodes.length - Math.PI / 2;
            map.set(node.id, {
                x: CENTER + RADIUS * Math.cos(angle),
                y: CENTER + RADIUS * Math.sin(angle),
            });
        });
        return map;
    }, [nodes]);

    const reload = async () => {
        const [loadedRelations, loadedNpcs] = await Promise.all([listMomentRelations(), listMomentNpcs()]);
        setRelations(loadedRelations);
        setNpcs(loadedNpcs);
    };

    const handleAutoGenerate = async () => {
        if (!owner || ownerNpcs.length === 0) {
            setError('先到朋友圈设置里，从这个角色生成几个路人');
            return;
        }
        setBusy(true);
        setError('');
        try {
            const edges = await generateMomentRelations(owner, ownerNpcs, apiConfig, apiPresets);
            if (edges.length === 0) {
                setError('没有生成出关系，再试一次或手动连线');
                return;
            }
            await clearAutoMomentRelations(owner.id);
            const refs = new Map<string, GraphNode>();
            refs.set(owner.name, { id: owner.id, name: owner.name, kind: 'character' });
            for (const npc of ownerNpcs) refs.set(npc.name, { id: npc.id, name: npc.name, kind: 'npc' });
            for (const edge of edges) {
                const from = refs.get(edge.fromName);
                const to = refs.get(edge.toName);
                if (!from || !to) continue;
                await putMomentRelation({
                    id: newMomentId('rel'),
                    ownerCharacterId: owner.id,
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
            await reload();
        } catch (err) {
            console.error('[Relations] 自动生成失败', err);
            setError(err instanceof Error ? err.message : '生成失败，请稍后重试');
        } finally {
            setBusy(false);
        }
    };

    const handleAdd = async () => {
        if (!owner || !fromId || !toId || fromId === toId) {
            setError('选两个不同的人再连线');
            return;
        }
        const from = nodes.find(node => node.id === fromId);
        const to = nodes.find(node => node.id === toId);
        if (!from || !to) return;
        const text = label.trim() || '认识';
        setError('');
        try {
            await putMomentRelation({
                id: newMomentId('rel'),
                ownerCharacterId: owner.id,
                fromId: from.id,
                fromName: from.name,
                fromKind: from.kind,
                toId: to.id,
                toName: to.name,
                toKind: to.kind,
                label: text.slice(0, 20),
                createdAt: Date.now(),
                source: 'manual',
            });
            setLabel('');
            setFromId('');
            setToId('');
            await reload();
        } catch (err) {
            console.error('[Relations] 连线失败', err);
            setError('保存失败，请稍后重试');
        }
    };

    const handleDelete = async (relation: MomentRelation) => {
        const confirmed = await requestConfirm({
            title: `删除「${relation.fromName} — ${relation.toName}」？`,
            message: '只会删掉这条关系连线，不影响角色和动态。',
            confirmText: '删除',
            variant: 'danger',
        });
        if (!confirmed) return;
        try {
            await deleteMomentRelation(relation.id);
            setRelations(prev => prev.filter(item => item.id !== relation.id));
        } catch (err) {
            console.error('[Relations] 删除失败', err);
            setError('删除失败，请稍后重试');
        }
    };

    return (
        <div className="relations-app" data-dark={theme.darkMode ? 'true' : 'false'}>
            <header className="relations-topbar">
                <button className="relations-back" onClick={closeApp} aria-label="返回桌面">
                    <ArrowLeft size={20} weight="bold" />
                </button>
                <strong>关系网</strong>
                <span className="relations-topbar-space" />
            </header>

            <div className="relations-scroll">
                {loading ? (
                    <div className="relations-empty">正在加载关系网…</div>
                ) : (
                    <>
                        <label className="relations-owner">
                            <span>看谁的关系网</span>
                            <select value={ownerId} onChange={event => setOwnerId(event.target.value)}>
                                {characters.map(char => (
                                    <option key={char.id} value={char.id}>{char.name}</option>
                                ))}
                            </select>
                        </label>

                        {owner && ownerNpcs.length === 0 && (
                            <div className="relations-empty">
                                <p>这个角色还没有路人</p>
                                <span>去朋友圈设置生成路人后，关系网会自动出现。</span>
                            </div>
                        )}

                        {owner && ownerNpcs.length > 0 && (
                            <>
                                <div className="relations-graph-wrap">
                                    <svg className="relations-graph" viewBox={`0 0 ${VIEW} ${VIEW}`} role="img" aria-label="人物关系图">
                                        {ownerRelations.map(relation => {
                                            const from = positions.get(relation.fromId);
                                            const to = positions.get(relation.toId);
                                            if (!from || !to) return null;
                                            return (
                                                <g key={relation.id}>
                                                    <line x1={from.x} y1={from.y} x2={to.x} y2={to.y} />
                                                    <text
                                                        x={(from.x + to.x) / 2}
                                                        y={(from.y + to.y) / 2 - 4}
                                                        textAnchor="middle"
                                                    >
                                                        {relation.label}
                                                    </text>
                                                </g>
                                            );
                                        })}
                                        {nodes.map(node => {
                                            const pos = positions.get(node.id);
                                            if (!pos) return null;
                                            return (
                                                <g key={node.id}>
                                                    <circle
                                                        cx={pos.x}
                                                        cy={pos.y}
                                                        r={node.kind === 'character' ? 25 : 20}
                                                        className={node.kind === 'character' ? 'is-character' : 'is-npc'}
                                                    />
                                                    <text className="relations-node-name" x={pos.x} y={pos.y + (node.kind === 'character' ? 40 : 35)} textAnchor="middle">
                                                        {node.name}
                                                    </text>
                                                </g>
                                            );
                                        })}
                                    </svg>
                                </div>

                                <div className="relations-actions">
                                    <button className="relations-primary" disabled={busy} onClick={() => void handleAutoGenerate()}>
                                        <ArrowsClockwise size={15} />
                                        {busy ? '生成中…' : '自动生成关系'}
                                    </button>
                                </div>
                                {error && <p className="relations-error">{error}</p>}

                                <div className="relations-card">
                                    <h3>手动连线</h3>
                                    <div className="relations-add-row">
                                        <select value={fromId} onChange={event => setFromId(event.target.value)}>
                                            <option value="">从谁</option>
                                            {nodes.map(node => <option key={node.id} value={node.id}>{node.name}</option>)}
                                        </select>
                                        <select value={toId} onChange={event => setToId(event.target.value)}>
                                            <option value="">到谁</option>
                                            {nodes.map(node => <option key={node.id} value={node.id}>{node.name}</option>)}
                                        </select>
                                    </div>
                                    <div className="relations-add-row">
                                        <input
                                            value={label}
                                            onChange={event => setLabel(event.target.value)}
                                            placeholder="关系，如 同事 / 邻居"
                                            maxLength={20}
                                        />
                                        <button className="relations-add" onClick={() => void handleAdd()}>
                                            <Plus size={15} /> 连线
                                        </button>
                                    </div>
                                </div>

                                <div className="relations-card">
                                    <h3>已有关系（{ownerRelations.length}）</h3>
                                    {ownerRelations.length === 0 && <p className="relations-hint">还没有连线，可以自动生成或手动添加。</p>}
                                    {ownerRelations.map(relation => (
                                        <div className="relations-edge-row" key={relation.id}>
                                            <span className="relations-edge-text">
                                                {relation.fromName} <b>{relation.label}</b> {relation.toName}
                                            </span>
                                            <button className="relations-delete" onClick={() => void handleDelete(relation)} aria-label="删除关系">
                                                <Trash size={15} />
                                            </button>
                                        </div>
                                    ))}
                                </div>
                            </>
                        )}
                    </>
                )}
            </div>
            {confirmDialog}
        </div>
    );
}

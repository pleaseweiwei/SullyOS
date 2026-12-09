import React, { useEffect, useState } from 'react';
import type { ImageGenerationApiConfig } from '../../types';
import { fetchAvailableImageModels, generateImage, isImageGenerationReady } from '../../utils/imageGeneration';

const IMAGE_SIZES = [
    { value: '1024x1024', label: '1024 × 1024（方图）' },
    { value: '1024x1536', label: '1024 × 1536（竖图）' },
    { value: '1536x1024', label: '1536 × 1024（横图）' },
    { value: '512x512', label: '512 × 512（小图）' },
];

interface ImageGenerationCharacter {
    id: string;
    name: string;
    description?: string;
}

interface ImageGenerationSettingsProps {
    value?: ImageGenerationApiConfig;
    characters: ImageGenerationCharacter[];
    onSave: (next: ImageGenerationApiConfig | undefined) => void;
}

/** 设置 → API 配置 → 生图：全局共用的 OpenAI 兼容 images/generations 接口。 */
export default function ImageGenerationSettings({ value, characters, onSave }: ImageGenerationSettingsProps) {
    const [baseUrl, setBaseUrl] = useState(value?.baseUrl || '');
    const [apiKey, setApiKey] = useState(value?.apiKey || '');
    const [model, setModel] = useState(value?.model || '');
    const [size, setSize] = useState(value?.size || '1024x1024');
    const [positivePrompt, setPositivePrompt] = useState(value?.positivePrompt || value?.stylePrompt || '');
    const [negativePrompt, setNegativePrompt] = useState(value?.negativePrompt || '');
    const [characterPrompts, setCharacterPrompts] = useState<Record<string, string>>(value?.characterPrompts || {});
    const [saved, setSaved] = useState(false);
    const [testing, setTesting] = useState(false);
    const [status, setStatus] = useState('');
    const [testImage, setTestImage] = useState('');
    const [probeLoading, setProbeLoading] = useState(false);
    const [availableModels, setAvailableModels] = useState<string[]>([]);

    useEffect(() => {
        setBaseUrl(value?.baseUrl || '');
        setApiKey(value?.apiKey || '');
        setModel(value?.model || '');
        setSize(value?.size || '1024x1024');
        setPositivePrompt(value?.positivePrompt || value?.stylePrompt || '');
        setNegativePrompt(value?.negativePrompt || '');
        setCharacterPrompts(value?.characterPrompts || {});
    }, [value?.baseUrl, value?.apiKey, value?.model, value?.size, value?.positivePrompt, value?.negativePrompt, value?.stylePrompt, value?.characterPrompts]);

    const current = (): ImageGenerationApiConfig | undefined => {
        const url = baseUrl.trim();
        const name = model.trim();
        if (!url || !name) return undefined;
        const prompts = Object.fromEntries(
            Object.entries(characterPrompts)
                .map(([id, prompt]) => [id, prompt.trim()] as const)
                .filter(([id, prompt]) => id && prompt),
        );
        return {
            baseUrl: url,
            apiKey: apiKey.trim(),
            model: name,
            size: size || '1024x1024',
            ...(positivePrompt.trim() ? { positivePrompt: positivePrompt.trim() } : {}),
            ...(negativePrompt.trim() ? { negativePrompt: negativePrompt.trim() } : {}),
            ...(Object.keys(prompts).length ? { characterPrompts: prompts } : {}),
        };
    };

    const handleSave = () => {
        const next = current();
        if (Boolean(baseUrl.trim()) !== Boolean(model.trim())) {
            setStatus('接口地址和模型需要一起填写');
            return;
        }
        onSave(next);
        setSaved(true);
        setStatus(next ? '已保存，所有需要 AI 图片的地方都会使用它' : '已清空，生图能力保持关闭');
        setTestImage('');
        window.setTimeout(() => setSaved(false), 1800);
    };

    const handleTest = async () => {
        const next = current();
        if (!next) {
            setStatus('先填写接口地址和模型');
            return;
        }
        setTesting(true);
        setStatus('正在生成测试图片，可能需要几十秒…');
        setTestImage('');
        try {
            const image = await generateImage(next, '一只在窗台上晒太阳的橘猫，生活感摄影，画面干净');
            setTestImage(image);
            setStatus('测试成功，接口可以正常出图');
        } catch (error) {
            setStatus(`测试失败：${error instanceof Error ? error.message : '请检查配置'}`);
        } finally {
            setTesting(false);
        }
    };

    const handleProbeModels = async () => {
        const url = baseUrl.trim();
        if (!url) { setStatus('先填接口地址'); return; }
        setProbeLoading(true);
        try {
            const list = await fetchAvailableImageModels(url, apiKey);
            setAvailableModels(list);
            if (list.length === 0) {
                setStatus('没探测到生图模型，你可以手动输入（该接口可能不支持 /models 或鉴权失败）');
            } else {
                setStatus(`探测到 ${list.length} 个生图模型：${list.join('、')}`);
                // 如果当前 model 为空，自动选第一个
                if (!model.trim()) setModel(list[0]);
            }
        } finally {
            setProbeLoading(false);
        }
    };

    return (
        <div className="api-connection-compact space-y-3" data-image-generation-settings>
            <p className="text-[10px] text-slate-400 leading-relaxed px-1">
                接入后，朋友圈发帖配图、路人头像等需要 AI 图片的位置都会共用这里的接口。未接入时各 App 保持原来的样子，不会额外请求图片。
            </p>

            <label className="block">
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest pl-1">接口地址</span>
                <input
                    value={baseUrl}
                    onChange={event => setBaseUrl(event.target.value)}
                    placeholder="https://api.openai.com/v1"
                    autoCapitalize="off"
                    spellCheck={false}
                    className="mt-1.5 w-full bg-white/50 border border-slate-200/60 rounded-xl px-4 py-2.5 text-sm font-mono focus:bg-white transition-all"
                />
                <span className="block mt-1 text-[10px] text-slate-400 pl-1">填到 /v1 即可，会自动补上 /images/generations。</span>
            </label>

            <label className="block">
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest pl-1">API Key</span>
                <input
                    type="password"
                    value={apiKey}
                    onChange={event => setApiKey(event.target.value)}
                    placeholder="sk-...（可留空）"
                    autoCapitalize="off"
                    spellCheck={false}
                    className="mt-1.5 w-full bg-white/50 border border-slate-200/60 rounded-xl px-4 py-2.5 text-sm font-mono focus:bg-white transition-all"
                />
            </label>

            <label className="block">
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest pl-1">模型</span>
                <div className="mt-1.5 flex gap-2">
                    <input
                        value={model}
                        onChange={event => setModel(event.target.value)}
                        placeholder={availableModels.length > 0 ? '从探测到的列表里选，或手动输入' : 'dall-e-3 / gpt-image-1 / flux'}
                        autoCapitalize="off"
                        spellCheck={false}
                        list="available-image-models"
                        className="flex-1 bg-white/50 border border-slate-200/60 rounded-xl px-4 py-2.5 text-sm font-mono focus:bg-white transition-all"
                    />
                    <button
                        type="button"
                        onClick={() => void handleProbeModels()}
                        disabled={probeLoading || !baseUrl.trim()}
                        title="自动探测该接口可用的生图模型"
                        className="px-3 py-2.5 rounded-xl border border-slate-200/60 text-slate-500 text-xs font-bold disabled:opacity-40 whitespace-nowrap"
                    >
                        {probeLoading ? '探测中…' : '🔍 探测模型'}
                    </button>
                </div>
                {availableModels.length > 0 && (
                    <datalist id="available-image-models">
                        {availableModels.map(m => <option key={m} value={m} />)}
                    </datalist>
                )}
                {availableModels.length > 0 && (
                    <div className="mt-1.5 pl-1 flex flex-wrap gap-1.5">
                        {availableModels.map(m => (
                            <button
                                key={m}
                                type="button"
                                onClick={() => setModel(m)}
                                className={`text-[10px] px-2 py-0.5 rounded-full border ${model === m ? 'bg-indigo-500 text-white border-indigo-500' : 'bg-white/50 text-slate-500 border-slate-200/60'}`}
                            >
                                {m}
                            </button>
                        ))}
                    </div>
                )}
            </label>

            <label className="block">
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest pl-1">尺寸</span>
                <select
                    value={size}
                    onChange={event => setSize(event.target.value)}
                    className="mt-1.5 w-full bg-white/50 border border-slate-200/60 rounded-xl px-3 py-2.5 text-sm focus:bg-white transition-all"
                >
                    {IMAGE_SIZES.map(item => (
                        <option key={item.value} value={item.value}>{item.label}</option>
                    ))}
                </select>
            </label>

            <label className="block">
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest pl-1">正向提示词（全局）</span>
                <textarea
                    value={positivePrompt}
                    onChange={event => setPositivePrompt(event.target.value)}
                    rows={2}
                    placeholder="例如：日系动画插画风，柔和自然光，画面干净统一"
                    className="mt-1.5 w-full bg-white/50 border border-slate-200/60 rounded-xl px-4 py-2.5 text-sm leading-relaxed focus:bg-white transition-all resize-none"
                />
                <span className="block mt-1 text-[10px] text-slate-400 pl-1">会追加到每一次生图的正向提示词里；留空则不加。</span>
            </label>

            <label className="block">
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest pl-1">负向提示词（可选）</span>
                <textarea
                    value={negativePrompt}
                    onChange={event => setNegativePrompt(event.target.value)}
                    rows={2}
                    placeholder="例如：模糊，低清，畸形手指，多余肢体，文字水印"
                    className="mt-1.5 w-full bg-white/50 border border-slate-200/60 rounded-xl px-4 py-2.5 text-sm leading-relaxed focus:bg-white transition-all resize-none"
                />
                <span className="block mt-1 text-[10px] text-slate-400 pl-1">
                    接口支持 negative_prompt 时随请求发送；不支持的接口会自动忽略，留空则不发送。
                </span>
            </label>

            <div className="rounded-2xl border border-slate-200/60 bg-white/40 p-3 space-y-2.5">
                <div className="px-1">
                    <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">角色外观提示词</span>
                    <p className="mt-1 text-[10px] text-slate-400 leading-relaxed">
                        用来固定角色的长相、发型、体型和常见穿搭。留空时自动从该角色的人设里读取。
                    </p>
                </div>
                {characters.length === 0 && <p className="px-1 text-[11px] text-slate-400">还没有角色。</p>}
                {characters.map(character => (
                    <label key={character.id} className="block">
                        <span className="text-[11px] font-semibold text-slate-500 pl-1">
                            {character.name}
                            {!characterPrompts[character.id]?.trim() && <span className="ml-1 font-normal text-slate-400">· 自动使用人设</span>}
                        </span>
                        <textarea
                            value={characterPrompts[character.id] || ''}
                            onChange={event => setCharacterPrompts(prev => ({ ...prev, [character.id]: event.target.value }))}
                            rows={2}
                            placeholder={character.description
                                ? `留空则读取人设：${character.description.slice(0, 48).replace(/\s+/g, ' ')}…`
                                : '留空则自动读取角色人设'}
                            className="mt-1 w-full bg-white/60 border border-slate-200/60 rounded-xl px-3 py-2 text-xs leading-relaxed focus:bg-white transition-all resize-none"
                        />
                    </label>
                ))}
            </div>

            <div className="flex gap-2">
                <button
                    type="button"
                    onClick={handleSave}
                    className="flex-1 py-2.5 rounded-xl bg-primary text-white text-xs font-bold active:scale-[0.99] transition-transform"
                >
                    {saved ? '已保存' : '保存生图设置'}
                </button>
                <button
                    type="button"
                    onClick={() => void handleTest()}
                    disabled={testing || !isImageGenerationReady(current())}
                    className="flex-1 py-2.5 rounded-xl border border-primary/30 text-primary text-xs font-bold disabled:opacity-40"
                >
                    {testing ? '测试中…' : '测试生图'}
                </button>
            </div>

            {status && <p className="text-[11px] text-slate-500 leading-relaxed px-1">{status}</p>}
            {testImage && (
                <img src={testImage} alt="生图测试结果" className="w-full max-h-56 object-contain rounded-xl border border-slate-200/60 bg-white" />
            )}
        </div>
    );
}

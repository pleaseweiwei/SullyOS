import React, { useEffect, useState } from 'react';
import type { ImageGenerationApiConfig } from '../../types';
import { generateImage, isImageGenerationReady } from '../../utils/imageGeneration';

const IMAGE_SIZES = [
    { value: '1024x1024', label: '1024 × 1024（方图）' },
    { value: '1024x1536', label: '1024 × 1536（竖图）' },
    { value: '1536x1024', label: '1536 × 1024（横图）' },
    { value: '512x512', label: '512 × 512（小图）' },
];

interface ImageGenerationSettingsProps {
    value?: ImageGenerationApiConfig;
    onSave: (next: ImageGenerationApiConfig | undefined) => void;
}

/** 设置 → API 配置 → 生图：全局共用的 OpenAI 兼容 images/generations 接口。 */
export default function ImageGenerationSettings({ value, onSave }: ImageGenerationSettingsProps) {
    const [baseUrl, setBaseUrl] = useState(value?.baseUrl || '');
    const [apiKey, setApiKey] = useState(value?.apiKey || '');
    const [model, setModel] = useState(value?.model || '');
    const [size, setSize] = useState(value?.size || '1024x1024');
    const [saved, setSaved] = useState(false);
    const [testing, setTesting] = useState(false);
    const [status, setStatus] = useState('');
    const [testImage, setTestImage] = useState('');

    useEffect(() => {
        setBaseUrl(value?.baseUrl || '');
        setApiKey(value?.apiKey || '');
        setModel(value?.model || '');
        setSize(value?.size || '1024x1024');
    }, [value?.baseUrl, value?.apiKey, value?.model, value?.size]);

    const current = (): ImageGenerationApiConfig | undefined => {
        const url = baseUrl.trim();
        const name = model.trim();
        if (!url || !name) return undefined;
        return { baseUrl: url, apiKey: apiKey.trim(), model: name, size: size || '1024x1024' };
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
                <input
                    value={model}
                    onChange={event => setModel(event.target.value)}
                    placeholder="dall-e-3 / gpt-image-1 / flux"
                    autoCapitalize="off"
                    spellCheck={false}
                    className="mt-1.5 w-full bg-white/50 border border-slate-200/60 rounded-xl px-4 py-2.5 text-sm font-mono focus:bg-white transition-all"
                />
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

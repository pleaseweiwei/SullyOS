import { describe, it, expect } from 'vitest';
import { convertSillyTavernCard, isSillyTavernCard } from './sillyTavernCard';

const v3Card = {
    spec: 'chara_card_v3',
    spec_version: '3.0',
    data: {
        name: '周锦宁',
        description: '',
        personality: '',
        scenario: '南苑7号楼312室',
        first_mes: '【作者禁止商用二传】',
        mes_example: '',
        system_prompt: '',
        post_history_instructions: '',
        character_book: {
            name: '周锦宁世界书',
            entries: [
                {
                    id: 0,
                    keys: [],
                    secondary_keys: [],
                    comment: 'top',
                    content: '顶部状态栏输出规则',
                    constant: true,
                    selective: true,
                    insertion_order: 2,
                    enabled: true,
                    position: 'before_char',
                    extensions: { position: 4, probability: 100, useProbability: true, depth: 2, role: 0, selectiveLogic: 0 },
                },
                {
                    id: 1,
                    keys: ['猫'],
                    secondary_keys: ['学校'],
                    comment: '猫系设定',
                    content: '他其实很喜欢猫',
                    constant: false,
                    selective: true,
                    insertion_order: 66,
                    enabled: false,
                    position: 'after_char',
                    extensions: {},
                },
                {
                    id: 2,
                    keys: [],
                    secondary_keys: [],
                    comment: '分割线',
                    content: '   ',
                    constant: false,
                    enabled: true,
                    position: 'before_char',
                },
            ],
        },
    },
};

describe('isSillyTavernCard', () => {
    it('识别酒馆 V2/V3 卡', () => {
        expect(isSillyTavernCard(v3Card)).toBe(true);
        // 没有 spec 的旧卡：靠酒馆特征字段识别
        expect(isSillyTavernCard({ name: '旧卡', first_mes: '你好' })).toBe(true);
    });

    it('不会把 SullyOS 自己的角色卡当成酒馆卡', () => {
        expect(isSillyTavernCard({ type: 'sully_character_card', name: '小明', systemPrompt: '你是小明' })).toBe(false);
    });
});

describe('convertSillyTavernCard', () => {
    const converted = convertSillyTavernCard(v3Card, 1_700_000_000_000);

    it('名字与世界观映射正确，人设为空时给出兜底', () => {
        expect(converted.character.name).toBe('周锦宁');
        expect(converted.character.worldview).toBe('南苑7号楼312室');
        // 这张卡正文全在世界书里，description 等字段为空
        expect(converted.character.systemPrompt).toContain('你是周锦宁');
        expect(converted.character.systemPrompt).toContain('请严格依据已挂载的世界书设定');
    });

    it('把 description / personality / 示例拼进 systemPrompt', () => {
        const rich = convertSillyTavernCard({
            spec: 'chara_card_v2',
            data: {
                name: '阿离',
                description: '一个嘴硬心软的剑客。',
                personality: '傲娇',
                system_prompt: '说话简短。',
                mes_example: '<START>\n{{char}}: 哼。',
            },
        });
        expect(rich.character.systemPrompt).toContain('一个嘴硬心软的剑客。');
        expect(rich.character.systemPrompt).toContain('【性格】\n傲娇');
        expect(rich.character.systemPrompt).toContain('【对话示例】');
    });

    it('内嵌世界书转成 SullyOS 条目：跳过空条目，字段语义对齐', () => {
        expect(converted.worldbooks).toHaveLength(2);
        expect(converted.worldbookCategory).toBe('周锦宁世界书');

        const [top, cat] = converted.worldbooks;
        expect(top.title).toBe('top');
        expect(top.content).toBe('顶部状态栏输出规则');
        expect(top.constant).toBe(true);
        // 酒馆 spec 的 position 字符串只有 before/after_char，真实位置以 extensions.position=4（按深度注入）为准
        expect(top.position).toBe(4);
        expect(top.depth).toBe(2);
        expect(top.order).toBe(2);
        expect(top.disable).toBe(false);
        expect(top.category).toBe('周锦宁世界书');

        // 酒馆 enabled=false → SullyOS disable=true；keys → key；after_char → 位置 1
        expect(cat.key).toEqual(['猫']);
        expect(cat.keysecondary).toEqual(['学校']);
        expect(cat.disable).toBe(true);
        expect(cat.position).toBe(1);
        expect(cat.order).toBe(66);
        expect(cat.sourceUid).toBe(1);
    });
});

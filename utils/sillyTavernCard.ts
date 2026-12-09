import type {
    Worldbook,
    WorldbookDepthRole,
    WorldbookPosition,
    WorldbookSelectiveLogic,
} from '../types';

/**
 * 酒馆（SillyTavern）角色卡导入。
 *
 * 酒馆 V2/V3 卡有两种来源：顶层 { spec: 'chara_card_v3', data: {...} } 的 JSON，
 * 或直接把角色字段平铺在顶层的旧卡。这里只做「格式识别 + 字段映射」，
 * 不碰存储和界面；角色落库、世界书入库由调用方完成。
 *
 * 关键差异：SullyOS 的 `description` 是「用户备注/爱称」，角色本人的人设放在
 * `systemPrompt`，世界观放在 `worldview`。所以酒馆卡的 description 不能塞进
 * SullyOS 的 description，否则会被当成用户给角色起的外号。
 */

type UnknownRecord = Record<string, unknown>;

export interface SillyTavernConvertedCharacter {
    name: string;
    /** 角色核心人设（落到 SullyOS 的 systemPrompt）。 */
    systemPrompt: string;
    /** 世界观与设定（落到 SullyOS 的 worldview）。 */
    worldview: string;
    /** 开场白（酒馆卡 first_mes）：落到 SullyOS 角色的 firstMes，首次打开聊天时作为第一条消息。 */
    firstMes: string;
    /** 备选开场白（酒馆卡 alternate_greetings）。 */
    alternateGreetings: string[];
}

export interface SillyTavernCardImport {
    character: SillyTavernConvertedCharacter;
    /** 内嵌世界书（character_book）转换后的 SullyOS 世界书条目。 */
    worldbooks: Worldbook[];
    /** 世界书分类名：优先用原书 name，缺省时用角色名兜底。 */
    worldbookCategory: string;
}

function isRecord(value: unknown): value is UnknownRecord {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown): string {
    return typeof value === 'string' ? value : '';
}

/** 关键词只留非空字符串，避免酒馆卡里的 null / 空串污染匹配。 */
function keywordList(value: unknown): string[] {
    return Array.isArray(value)
        ? value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        : [];
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    return Math.min(max, Math.max(min, Math.trunc(num)));
}

function nullableBool(value: unknown): boolean | null {
    if (value == null) return null;
    return value === true;
}

/**
 * 酒馆把位置写在 extensions.position（旧数字，信息完整）和 position（V2/V3 规范字符串）两处。
 * spec 里的 position 只有 before_char / after_char 两种，at_depth 之类会被压成 after_char，
 * 所以数字字段才是真实位置，优先认它，字符串只作兜底。
 */
const POSITION_BY_NAME: Record<string, WorldbookPosition> = {
    before_char: 0,
    after_char: 1,
    authors_note_top: 2,
    before_an: 2,
    authors_note_bottom: 3,
    after_an: 3,
    at_depth: 4,
    before_examples: 5,
    after_examples: 6,
};

function readPosition(entry: UnknownRecord, extension: UnknownRecord): WorldbookPosition {
    const fromExtension = Number(extension.position);
    if (Number.isInteger(fromExtension) && fromExtension >= 0 && fromExtension <= 6) {
        return fromExtension as WorldbookPosition;
    }
    const name = text(entry.position).trim().toLowerCase();
    if (name in POSITION_BY_NAME) return POSITION_BY_NAME[name];
    const fromName = Number(entry.position);
    if (Number.isInteger(fromName) && fromName >= 0 && fromName <= 6) return fromName as WorldbookPosition;
    return 0;
}

function readRole(value: unknown): WorldbookDepthRole | null {
    if (value == null) return null;
    return clampInt(value, 0, 2, 0) as WorldbookDepthRole;
}

/**
 * 酒馆卡识别：带 spec 标记的直接认；没有 spec 的旧卡看它是否具备酒馆特征字段。
 * SullyOS 自己的卡 type 是 sully_character_card，不会命中这里。
 */
export function isSillyTavernCard(parsed: unknown): boolean {
    if (!isRecord(parsed)) return false;
    if (typeof parsed.spec === 'string' && /^chara_card_v\d/i.test(parsed.spec)) return true;
    const root = isRecord(parsed.data) ? parsed.data : parsed;
    return typeof root.name === 'string'
        && ('first_mes' in root || 'mes_example' in root || 'character_book' in root);
}

function toWorldbook(
    entry: UnknownRecord,
    index: number,
    category: string,
    now: number,
): Worldbook {
    const extension = isRecord(entry.extensions) ? entry.extensions : {};
    const position = readPosition(entry, extension);
    const primary = keywordList(entry.keys);
    const secondary = keywordList(entry.secondary_keys);
    const sourceUid = Number(entry.id);

    return {
        id: `wb-${now}-${index}-${Math.random().toString(36).slice(2, 8)}`,
        title: text(entry.comment).trim() || text(entry.name).trim() || `条目 ${index + 1}`,
        content: text(entry.content),
        category,
        createdAt: now,
        updatedAt: now,
        // V3 用 keys / secondary_keys，V2 和世界书导出用 key / keysecondary，两套都认。
        key: primary.length ? primary : keywordList(entry.key),
        keysecondary: secondary.length ? secondary : keywordList(entry.keysecondary),
        constant: entry.constant === true,
        selective: entry.selective === true,
        selectiveLogic: clampInt(extension.selectiveLogic ?? entry.selectiveLogic, 0, 3, 0) as WorldbookSelectiveLogic,
        order: Number.isFinite(Number(entry.insertion_order))
            ? Number(entry.insertion_order)
            : (Number.isFinite(Number(entry.order)) ? Number(entry.order) : 100),
        position,
        // 酒馆用 enabled 表示启用，SullyOS 用 disable 表示停用，语义相反。
        disable: entry.enabled === false || entry.disable === true,
        probability: clampInt(extension.probability ?? entry.probability, 0, 100, 100),
        useProbability: (extension.useProbability ?? entry.useProbability) === true,
        depth: clampInt(extension.depth ?? entry.depth, 0, 999, 4),
        role: position === 4 ? readRole(extension.role ?? entry.role) : null,
        scanDepth: (extension.scan_depth ?? entry.scan_depth) == null
            ? null
            : clampInt(extension.scan_depth ?? entry.scan_depth, 0, 999, 4),
        caseSensitive: nullableBool(extension.case_sensitive ?? entry.caseSensitive),
        matchWholeWords: nullableBool(extension.match_whole_words ?? entry.matchWholeWords),
        sourceUid: Number.isFinite(sourceUid) ? sourceUid : index,
    };
}

/**
 * 把酒馆 V2/V3 角色卡转换成 SullyOS 的角色字段 + 世界书条目。
 * 空白条目（酒馆里常拿空 content 当分割线）直接跳过，不生成无效世界书。
 */
export function convertSillyTavernCard(parsed: UnknownRecord, now = Date.now()): SillyTavernCardImport {
    const root = isRecord(parsed.data) ? parsed.data : parsed;
    const name = text(root.name).trim() || '导入角色';

    // 人设：酒馆把内容拆在 description / personality / system_prompt / mes_example / post_history_instructions，
    // SullyOS 只有 systemPrompt 一个口子，这里按语义拼成一段。
    const blocks: string[] = [];
    const description = text(root.description).trim();
    if (description) blocks.push(description);
    const personality = text(root.personality).trim();
    if (personality) blocks.push(`【性格】\n${personality}`);
    const systemPrompt = text(root.system_prompt).trim();
    if (systemPrompt) blocks.push(systemPrompt);
    const examples = text(root.mes_example).trim();
    if (examples) blocks.push(`【对话示例】\n${examples}`);
    const postHistory = text(root.post_history_instructions).trim();
    if (postHistory) blocks.push(postHistory);

    const persona = blocks.length
        ? `你是${name}。\n\n${blocks.join('\n\n')}`
        // 有些卡（例如只靠世界书承载设定的卡）没有正文人设，给一句兜底，避免落到默认的「温柔AI伴侣」。
        : `你是${name}。请严格依据已挂载的世界书设定进行扮演。`;

    const book = isRecord(root.character_book) ? root.character_book : null;
    const rawEntries = book
        ? (Array.isArray(book.entries)
            ? book.entries
            : (isRecord(book.entries) ? Object.values(book.entries) : []))
        : [];
    const category = text(book?.name).trim() || `${name} 的世界书`;

    // 开场白：酒馆卡的 first_mes（V3 在 data.first_mes，旧卡平铺在顶层），
    // alternate_greetings 是一组备选开场白，一并收进来但当前只展示主开场白。
    const firstMes = text(root.first_mes).trim();
    const alternateGreetings = keywordList(root.alternate_greetings).map(item => item.trim()).filter(Boolean);

    const worldbooks = rawEntries.flatMap((raw, index): Worldbook[] => {
        if (!isRecord(raw)) return [];
        if (!text(raw.content).trim()) return [];
        return [toWorldbook(raw, index, category, now)];
    });

    return {
        character: {
            name,
            systemPrompt: persona,
            worldview: text(root.scenario).trim(),
            firstMes,
            alternateGreetings,
        },
        worldbooks,
        worldbookCategory: category,
    };
}

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

/** 扫 PNG 的 tEXt / iTXt 块，返回「关键字 → 文本」。不校验 CRC，读到坏块就停。 */
function readPngTextChunks(bytes: Uint8Array): Map<string, string> {
    const chunks = new Map<string, string>();
    if (bytes.length < 8 || PNG_SIGNATURE.some((byte, index) => bytes[index] !== byte)) return chunks;
    const decoder = new TextDecoder('utf-8');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let offset = 8; offset + 8 <= bytes.length;) {
        const length = view.getUint32(offset);
        const type = decoder.decode(bytes.subarray(offset + 4, offset + 8));
        const dataStart = offset + 8;
        const dataEnd = dataStart + length;
        if (dataEnd + 4 > bytes.length) break;
        const data = bytes.subarray(dataStart, dataEnd);
        if (type === 'tEXt') {
            const zero = data.indexOf(0);
            if (zero > 0) chunks.set(decoder.decode(data.subarray(0, zero)), decoder.decode(data.subarray(zero + 1)));
        } else if (type === 'iTXt') {
            const zero = data.indexOf(0);
            if (zero > 0 && zero + 3 <= data.length) {
                const keyword = decoder.decode(data.subarray(0, zero));
                const compressed = data[zero + 1];
                let cursor = zero + 3; // 跳过压缩标志与压缩方法
                const languageEnd = data.indexOf(0, cursor);
                if (languageEnd < 0) { offset = dataEnd + 4; continue; }
                cursor = languageEnd + 1;
                const translatedEnd = data.indexOf(0, cursor);
                if (translatedEnd < 0) { offset = dataEnd + 4; continue; }
                cursor = translatedEnd + 1;
                // 只认未压缩的 iTXt；压缩文本需要解压，而酒馆导出默认不压缩。
                if (compressed === 0) chunks.set(keyword, decoder.decode(data.subarray(cursor)));
            }
        } else if (type === 'IEND') {
            break;
        }
        offset = dataEnd + 4;
    }
    return chunks;
}

function base64ToUtf8(value: string): string | null {
    try {
        const binary = atob(value.trim());
        return new TextDecoder('utf-8').decode(Uint8Array.from(binary, ch => ch.charCodeAt(0)));
    } catch {
        return null;
    }
}

function bytesToBase64(bytes: Uint8Array): string {
    let binary = '';
    const step = 0x8000;
    for (let index = 0; index < bytes.length; index += step) {
        binary += String.fromCharCode(...bytes.subarray(index, index + step));
    }
    return btoa(binary);
}

/**
 * 从酒馆 PNG 卡里取出角色 JSON。
 *
 * 酒馆把整张角色卡 JSON 用 base64 塞进 PNG 的 tEXt / iTXt 块，关键字通常是 chara
 * （部分工具用 ccv3）。同时返回整张 PNG 的 data URL，导入时直接当角色头像。
 * 取不到（不是酒馆卡 / 块被压缩 / JSON 损坏）时返回 null，由调用方保留原始报错。
 */
export function extractSillyTavernCardFromPng(bytes: Uint8Array): { card: unknown; avatar: string } | null {
    const chunks = readPngTextChunks(bytes);
    for (const keyword of ['chara', 'ccv3']) {
        const raw = chunks.get(keyword);
        if (!raw) continue;
        let card: unknown = null;
        try { card = JSON.parse(raw); } catch { /* 酒馆卡通常是 base64，往下再解一次 */ }
        if (!card) {
            const decoded = base64ToUtf8(raw);
            if (decoded) {
                try { card = JSON.parse(decoded); } catch { /* 不是合法 JSON，换下一个关键字 */ }
            }
        }
        if (isRecord(card)) {
            return { card, avatar: `data:image/png;base64,${bytesToBase64(bytes)}` };
        }
    }
    return null;
}

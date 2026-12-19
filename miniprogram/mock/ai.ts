import type { AiConversationItem, AiQuickPrompt } from '../types/ai';

export const MOCK_AI_SEED_CONVERSATION: readonly AiConversationItem[] = [
  {
    id: 'welcome',
    role: 'bot',
    text: '今天想给谁挑花？说说场合、想要的花束形态或喜欢的花，我帮你挑花、写贺卡。',
  },
];

export const MOCK_AI_QUICK_PROMPTS: readonly AiQuickPrompt[] = [
  {
    id: 'mom',
    label: '送妈妈生日，耐放显大方',
    userMessage: '送妈妈生日，耐放显大方',
  },
  {
    id: 'box',
    label: '想要特别一点的生日花盒',
    userMessage: '想要特别一点的生日花盒',
  },
  {
    id: 'home',
    label: '自己摆，喜欢白绿色',
    userMessage: '自己摆，喜欢白绿色',
  },
  {
    id: 'card',
    label: '换一句更简短高级的贺卡',
    userMessage: '换一句更简短高级的贺卡',
  },
];

export interface MockAiMatcherRule {
  readonly keywords: readonly string[];
  readonly replyText: string;
  readonly bouquetIds: readonly string[];
  readonly greetingCard: string;
}

export const SHORT_GREETINGS = [
  '愿你手边有花，心里有光。',
  '寻常日子，也值得一束花。',
  '把好天气，留一份给你。',
  '愿此刻的欢喜，慢慢开。',
] as const;

export const MOCK_AI_MATCHER_RULES: readonly MockAiMatcherRule[] = [
  {
    keywords: ['妈妈', '长辈', '母亲', '阿姨', '奶奶', '外婆', '耐放'],
    replyText: '想送得大方，又省去找花瓶的功夫，可以看看这两种搭配。',
    bouquetIds: ['camellia-carnation', 'bucket-rose'],
    greetingCard: '愿花在案头慢慢开，愿您日日都有好心情。',
  },
  {
    keywords: ['花盒', '礼盒', '蛋糕', '派对'],
    replyText: '把蜜桃色玫瑰装进精致礼盒里，很适合摆在生日桌中央。',
    bouquetIds: ['cake-peach', 'camellia-calla'],
    greetingCard: '新的一岁，愿你的愿望都有地方开花。',
  },
  {
    keywords: ['清冷', '简约', '极简', '白绿', '男生', '乔迁'],
    replyText: '可以从白绿和雾蓝两种配色里挑，放在房间里也清爽。',
    bouquetIds: ['white-green', 'hydrangea-table'],
    greetingCard: '愿往后的日子，安静明亮，自在舒展。',
  },
  {
    keywords: ['花篮', '探望', '野餐', '春游', '探病'],
    replyText: '拎着就能出发的花礼，到了野餐垫或床头也方便摆放。',
    bouquetIds: ['basket-daisy', 'sunflower-bag'],
    greetingCard: '带来一点晴天，陪你度过今天。',
  },
  {
    keywords: ['纪念日', '表白', '浪漫', '爱人', '情人节'],
    replyText: '荔枝玫瑰的柔粉和芍药的粉蓝，都适合把心意说得轻一点。',
    bouquetIds: ['lychee', 'peony-hydrangea'],
    greetingCard: '寻常的一天，因为是和你，就值得纪念。',
  },
  {
    keywords: ['日常', '轻束', '小束', '小巧', '轻巧', '居家', '自留', '桌面', '摆件', '随手'],
    replyText: '日常轻束小巧不占地方，摆在书桌、餐桌或窗边都刚刚好。',
    bouquetIds: ['daisy-mini', 'hydrangea-table'],
    greetingCard: '一小束晴天，送给今天的你。',
  },
  {
    keywords: ['生日', '闺蜜'],
    replyText: '奶黄郁金香和粉蓝芍药都适合做生日花礼，看看哪种颜色更像她。',
    bouquetIds: ['tulip-cream', 'peony-hydrangea'],
    greetingCard: '又是一年花开，愿你自在生长。',
  },
];

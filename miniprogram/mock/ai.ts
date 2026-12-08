import type { AiConversationItem, AiQuickPrompt } from '../types/ai';

/** AI 花艺顾问开场与示例多轮对话（对照 prototypes/tiaohua.html S03） */
export const MOCK_AI_SEED_CONVERSATION: readonly AiConversationItem[] = [
  {
    id: 'seed-1',
    role: 'bot',
    text: 'Hi～直接告诉我你要送谁、大概预算，或者随口形容一下 TA 的气质，我帮你挑最对味的花束，顺手写张不尴尬的贺卡。',
  },
  {
    id: 'seed-2',
    role: 'user',
    text: '闺蜜下周 26 岁生日，她平时穿衣很简约干净，不太喜欢太甜腻的大红大粉',
  },
  {
    id: 'seed-3',
    role: 'bot',
    text: '懂了！她会更吃低饱和、有呼吸感的配色。给你挑了 2 束不容易撞款、拿在手里很显审美的：',
    bouquetIds: ['tulip-cream', 'white-green'],
    bouquetReasons: {
      'tulip-cream': '奶黄配淡粉自带松弛春日感，不过分甜腻，养两天还会自然弯出弧度。',
      'white-green': '零甜腻感的干净白绿色系，特别衬简约穿搭，拍照极显审美。',
    },
    greetingCard: '二十六岁的新一岁，愿你永远自在舒展，手边常有好天气和新鲜花。',
  },
];

export const MOCK_AI_QUICK_PROMPTS: readonly AiQuickPrompt[] = [
  {
    id: 'mom',
    label: '送妈妈生日，耐放显大方',
    userMessage: '送妈妈生日，耐放显大方',
  },
  {
    id: 'cake',
    label: '想要特别一点的生日蛋糕花',
    userMessage: '想要特别一点的生日蛋糕花',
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
    keywords: ['蛋糕', '派对'],
    replyText: '把蜜桃色玫瑰叠成蛋糕的样子，很适合摆在生日桌中央。',
    bouquetIds: ['cake-peach'],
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
    keywords: ['百元', '一百', '小束', '性价比', '便宜', '实惠', '平价'],
    replyText: '可以从枝数轻巧的迷你束问价，具体金额以花店当天报价为准。',
    bouquetIds: ['daisy-mini'],
    greetingCard: '一小束晴天，送给今天的你。',
  },
  {
    keywords: ['生日', '闺蜜'],
    replyText: '奶黄郁金香和粉蓝芍药都适合做生日花礼，看看哪种颜色更像她。',
    bouquetIds: ['tulip-cream', 'peony-hydrangea'],
    greetingCard: '又是一年花开，愿你自在生长。',
  },
];

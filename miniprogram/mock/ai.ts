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

export const MOCK_AI_MATCHER_RULES: readonly MockAiMatcherRule[] = [
  {
    keywords: ['贺卡', '文案', '祝福语', '简短'],
    replyText: '给你换成更克制留白的版本，手写在空白卡片上非常耐看：',
    bouquetIds: [],
    greetingCard: '生辰快乐，自在如风，常有花开。',
  },
  {
    keywords: ['妈妈', '长辈', '母亲', '阿姨', '奶奶', '大方', '体面'],
    replyText: '送妈妈或长辈首选花期长、回家不用费心剪插的大气款，这两款很稳妥：',
    bouquetIds: ['bucket-rose', 'camellia-carnation'],
    greetingCard: '妈妈生日快乐，愿您每天都有好心情，像这束花一样明媚舒心、平安康健。',
  },
  {
    keywords: ['蛋糕', '派对', '惊喜'],
    replyText: '最近生日派对超火的是这种三层蜜桃玫瑰鲜花蛋糕，搭配法式手捧一起送很有惊喜感：',
    bouquetIds: ['cake-peach', 'lychee'],
    greetingCard: '把一整年的甜与花香叠成生日蛋糕送给你，愿你岁岁常欢愉。',
  },
  {
    keywords: ['猫', '狗', '宠物', '养宠', '安全'],
    replyText: '帮你避开了对宠物不友好的花材，挑了两款猫狗友好且颜值很稳的配方：',
    bouquetIds: ['bucket-rose', 'camellia-calla'],
    greetingCard: '愿你和家里的小毛孩，每天都自在晒太阳、平安喜乐。',
  },
  {
    keywords: ['清冷', '简约', '极简', '白绿', '男生', '乔迁'],
    replyText: '极简清透不甜腻的白绿或雾蓝系最显品位，这两款放在空间里非常加分：',
    bouquetIds: ['white-green', 'hydrangea-table'],
    greetingCard: '清透舒展，愿新的一段日子安静明亮、顺遂常伴。',
  },
  {
    keywords: ['花篮', '探望', '野餐', '春游', '治愈'],
    replyText: '松弛出片又自带好心情的组合，藤编花篮与晴日手提花袋都很适合随手拎着出发：',
    bouquetIds: ['basket-daisy', 'sunflower-bag'],
    greetingCard: '把一整篮春天和阳光带给你，愿你每天都轻松明朗。',
  },
];

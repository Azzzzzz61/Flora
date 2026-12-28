import type {
  BouquetFormDirectoryItem,
  BouquetFormFilter,
  BouquetItem,
  BouquetSubFilter,
  RecipePrefTag,
} from '../types/bouquet';
import type { StemSpec } from '../types/species';
import { MOCK_SPECIES } from './species';

/** 微信定制配方卡一键可勾选偏好（S07 与我的 S02 统一） */
export const RECIPE_PREF_OPTIONS: readonly RecipePrefTag[] = [
  '允许当日同色系微调',
  '不要百合/浓香',
  '养宠安全优先',
];

export const FORM_TABS: readonly { readonly id: BouquetFormFilter; readonly label: string }[] = [
  { id: 'all', label: '推荐' },
  { id: 'bouquet', label: '手捧花' },
  { id: 'bucket', label: '抱抱桶' },
  { id: 'basket', label: '花篮' },
  { id: 'box', label: '花盒' },
  { id: 'table', label: '桌花' },
  { id: 'mini', label: '迷你束' },
];

export const SUB_FILTER_TABS: readonly { readonly id: BouquetSubFilter; readonly label: string }[] = [
  { id: 'all', label: '全部款式' },
  { id: 'gentle', label: '温柔低饱和' },
  { id: 'gift', label: '生日 / 纪念日' },
  { id: 'long', label: '耐放好打理' },
];

export const BOUQUET_FORM_DIRECTORY: readonly BouquetFormDirectoryItem[] = [
  { id: 'bouquet', name: '手捧花', subtitle: '经典自然螺旋打法', imageKey: 'tiaohua/bouquet-champagne-orchid-bouquet.jpg' },
  { id: 'bucket', name: '抱抱桶', subtitle: '立体免插瓶好打理', imageKey: 'tiaohua/bouquet-red-rose-wing-bucket.jpg' },
  { id: 'basket', name: '手提花篮', subtitle: '松弛出片适合探望', imageKey: 'tiaohua/bouquet-pink-rose-basket.jpg' },
  { id: 'box', name: '鲜花花盒', subtitle: '精致仪式感藏礼', imageKey: 'tiaohua/bouquet-tulip-moss-box.jpg' },
  { id: 'table', name: '桌花瓶插', subtitle: '居家客厅日常美学', imageKey: 'tiaohua/bouquet-white-orchid-vase.jpg' },
  { id: 'mini', name: '迷你小束', subtitle: '悦己轻礼无负担', imageKey: 'tiaohua/bouquet-pink-yellow-tulip-mini.jpg' },
];

/**
 * 从已登记花材生成「所用花材」单材卡，保证 stems 与 mock/species.ts 的安全标记、
 * 学名、花色与 relatedBouquetIds 同源一致。
 */
function buildSpeciesStem(
  speciesId: string,
  config: {
    readonly id: string;
    readonly stepIndex: StemSpec['stepIndex'];
    readonly role: StemSpec['role'];
    readonly roleLabel: string;
  }
): StemSpec {
  const sp = MOCK_SPECIES.find((item) => item.id === speciesId);
  if (!sp) {
    throw new Error('未在 mock/species.ts 登记的花材：' + speciesId);
  }
  return {
    id: config.id,
    speciesId: sp.id,
    stepIndex: config.stepIndex,
    role: config.role,
    roleLabel: config.roleLabel,
    isMain: config.role === 'main',
    name: sp.name,
    latin: sp.latin,
    imageKey: sp.imageKey,
    orb: sp.orb,
    season: sp.season,
    vaseLife: sp.vaseLife,
    careDifficulty: sp.careDifficulty,
    scent: sp.scent,
    petSafe: sp.petSafe,
    petLabel: sp.petLabel,
    meaning: sp.meaning,
    altText: sp.alternatives.map((alt) => alt.name).join(' / '),
    alternatives: sp.alternatives,
    careSteps: sp.careSteps,
    relatedBouquetIds: sp.relatedBouquetIds,
  };
}

const STEMS_MARIGOLD_SCULPTURE: readonly StemSpec[] = [
  buildSpeciesStem("tagetes-marigold", {
    id: "marigold-sculpture-tagetes-marigold-1", stepIndex: "①", role: "main", roleLabel: "主花",
  }),
];

const STEMS_TULIP_MOSS_BOX: readonly StemSpec[] = [
  buildSpeciesStem("ranunculus", {
    id: "tulip-moss-box-ranunculus-1", stepIndex: "①", role: "main", roleLabel: "主花",
  }),
  buildSpeciesStem("tulip", {
    id: "tulip-moss-box-tulip-2", stepIndex: "①", role: "main", roleLabel: "主花",
  }),
  buildSpeciesStem("oncidium-yellow", {
    id: "tulip-moss-box-oncidium-yellow-3", stepIndex: "②", role: "secondary", roleLabel: "配花",
  }),
];

const STEMS_RED_ROSE_WING_BUCKET: readonly StemSpec[] = [
  buildSpeciesStem("rose-carola", {
    id: "red-rose-wing-bucket-rose-carola-1", stepIndex: "①", role: "main", roleLabel: "主花",
  }),
];

const STEMS_PINK_GERBERA_LEAF: readonly StemSpec[] = [
  buildSpeciesStem("gerbera-black-eye-pink", {
    id: "pink-gerbera-leaf-gerbera-black-eye-pink-1", stepIndex: "①", role: "main", roleLabel: "主花",
  }),
  buildSpeciesStem("gypsophila", {
    id: "pink-gerbera-leaf-gypsophila-2", stepIndex: "②", role: "secondary", roleLabel: "配花",
  }),
  buildSpeciesStem("peperomia-argyreia", {
    id: "pink-gerbera-leaf-peperomia-argyreia-3", stepIndex: "③", role: "foliage", roleLabel: "叶材",
  }),
  buildSpeciesStem("aspidistra-leaf", {
    id: "pink-gerbera-leaf-aspidistra-leaf-4", stepIndex: "③", role: "foliage", roleLabel: "叶材",
  }),
];

const STEMS_WHITE_ORCHID_VASE: readonly StemSpec[] = [
  buildSpeciesStem("orchid", {
    id: "white-orchid-vase-orchid-1", stepIndex: "①", role: "main", roleLabel: "主花",
  }),
];

const STEMS_PINK_ROSE_BASKET: readonly StemSpec[] = [
  buildSpeciesStem("rose", {
    id: "pink-rose-basket-rose-1", stepIndex: "①", role: "main", roleLabel: "主花",
  }),
  buildSpeciesStem("rose-pink-avalanche", {
    id: "pink-rose-basket-rose-pink-avalanche-2", stepIndex: "①", role: "main", roleLabel: "主花",
  }),
];

const STEMS_CHAMPAGNE_ORCHID_BOUQUET: readonly StemSpec[] = [
  buildSpeciesStem("rose-cream-bubble", {
    id: "champagne-orchid-bouquet-rose-cream-bubble-1", stepIndex: "①", role: "main", roleLabel: "主花",
  }),
  buildSpeciesStem("rose-champagne", {
    id: "champagne-orchid-bouquet-rose-champagne-2", stepIndex: "①", role: "main", roleLabel: "主花",
  }),
  buildSpeciesStem("orchid", {
    id: "champagne-orchid-bouquet-orchid-3", stepIndex: "①", role: "main", roleLabel: "主花",
  }),
];

const STEMS_RED_ROSE_ACRYLIC_BOX: readonly StemSpec[] = [
  buildSpeciesStem("rose-carola", {
    id: "red-rose-acrylic-box-rose-carola-1", stepIndex: "①", role: "main", roleLabel: "主花",
  }),
  buildSpeciesStem("orchid", {
    id: "red-rose-acrylic-box-orchid-2", stepIndex: "②", role: "secondary", roleLabel: "配花",
  }),
];

const STEMS_NOBLE_FIR_BUCKET: readonly StemSpec[] = [
  buildSpeciesStem("noble-fir", {
    id: "noble-fir-bucket-noble-fir-1", stepIndex: "①", role: "main", roleLabel: "主花",
  }),
];

const STEMS_CALLA_GREEN_CASCADE: readonly StemSpec[] = [
  buildSpeciesStem("calla", {
    id: "calla-green-cascade-calla-1", stepIndex: "①", role: "main", roleLabel: "主花",
  }),
  buildSpeciesStem("anthurium-green", {
    id: "calla-green-cascade-anthurium-green-2", stepIndex: "①", role: "main", roleLabel: "主花",
  }),
  buildSpeciesStem("orchid", {
    id: "calla-green-cascade-orchid-3", stepIndex: "②", role: "secondary", roleLabel: "配花",
  }),
  buildSpeciesStem("amaranthus-green", {
    id: "calla-green-cascade-amaranthus-green-4", stepIndex: "②", role: "secondary", roleLabel: "配花",
  }),
];

const STEMS_LAVENDER_IRIS_MINI: readonly StemSpec[] = [
  buildSpeciesStem("iris-lavender", {
    id: "lavender-iris-mini-iris-lavender-1", stepIndex: "①", role: "main", roleLabel: "主花",
  }),
];

const STEMS_BURGUNDY_ANTHURIUM_TABLE: readonly StemSpec[] = [
  buildSpeciesStem("mum-burgundy-pompon", {
    id: "burgundy-anthurium-table-mum-burgundy-pompon-1", stepIndex: "①", role: "main", roleLabel: "主花",
  }),
  buildSpeciesStem("anthurium-green", {
    id: "burgundy-anthurium-table-anthurium-green-2", stepIndex: "①", role: "main", roleLabel: "主花",
  }),
  buildSpeciesStem("dahlia-peach", {
    id: "burgundy-anthurium-table-dahlia-peach-3", stepIndex: "②", role: "secondary", roleLabel: "配花",
  }),
];

const STEMS_ICE_BLUE_ROSE_BOUQUET: readonly StemSpec[] = [
  buildSpeciesStem("rose-avalanche", {
    id: "ice-blue-rose-bouquet-rose-avalanche-1", stepIndex: "①", role: "main", roleLabel: "主花",
  }),
  buildSpeciesStem("delphinium", {
    id: "ice-blue-rose-bouquet-delphinium-2", stepIndex: "②", role: "secondary", roleLabel: "配花",
  }),
];

const STEMS_BUNNY_SWEETPEA_BOX: readonly StemSpec[] = [
  buildSpeciesStem("ranunculus", {
    id: "bunny-sweetpea-box-ranunculus-1", stepIndex: "①", role: "main", roleLabel: "主花",
  }),
  buildSpeciesStem("sweet-pea-white", {
    id: "bunny-sweetpea-box-sweet-pea-white-2", stepIndex: "②", role: "secondary", roleLabel: "配花",
  }),
];

const STEMS_CALLA_ARC_BOUQUET: readonly StemSpec[] = [
  buildSpeciesStem("calla", {
    id: "calla-arc-bouquet-calla-1", stepIndex: "①", role: "main", roleLabel: "主花",
  }),
];

const STEMS_PINK_YELLOW_TULIP_MINI: readonly StemSpec[] = [
  buildSpeciesStem("tulip", {
    id: "pink-yellow-tulip-mini-tulip-1", stepIndex: "①", role: "main", roleLabel: "主花",
  }),
  buildSpeciesStem("tulip-yellow", {
    id: "pink-yellow-tulip-mini-tulip-yellow-2", stepIndex: "②", role: "secondary", roleLabel: "配花",
  }),
];

const STEMS_BLACK_CONE_RED_ROSE: readonly StemSpec[] = [
  buildSpeciesStem("rose-carola", {
    id: "black-cone-red-rose-rose-carola-1", stepIndex: "①", role: "main", roleLabel: "主花",
  }),
];

const STEMS_MANTA_OAT_BOUQUET: readonly StemSpec[] = [
  buildSpeciesStem("rose-manta", {
    id: "manta-oat-bouquet-rose-manta-1", stepIndex: "①", role: "main", roleLabel: "主花",
  }),
  buildSpeciesStem("hydrangea", {
    id: "manta-oat-bouquet-hydrangea-2", stepIndex: "①", role: "main", roleLabel: "主花",
  }),
  buildSpeciesStem("tulip", {
    id: "manta-oat-bouquet-tulip-3", stepIndex: "②", role: "secondary", roleLabel: "配花",
  }),
  buildSpeciesStem("clematis-lavender", {
    id: "manta-oat-bouquet-clematis-lavender-4", stepIndex: "②", role: "secondary", roleLabel: "配花",
  }),
  buildSpeciesStem("spiraea", {
    id: "manta-oat-bouquet-spiraea-5", stepIndex: "③", role: "foliage", roleLabel: "叶材",
  }),
];

const STEMS_PINK_ORCHID_POT: readonly StemSpec[] = [
  buildSpeciesStem("orchid-pink", {
    id: "pink-orchid-pot-orchid-pink-1", stepIndex: "①", role: "main", roleLabel: "主花",
  }),
];

const STEMS_WHITE_ROSE_RIBBON_BOX: readonly StemSpec[] = [
  buildSpeciesStem("rose-avalanche", {
    id: "white-rose-ribbon-box-rose-avalanche-1", stepIndex: "①", role: "main", roleLabel: "主花",
  }),
];

const STEMS_BLUE_DELPHINIUM_BASKET: readonly StemSpec[] = [
  buildSpeciesStem("rose-avalanche", {
    id: "blue-delphinium-basket-rose-avalanche-1", stepIndex: "①", role: "main", roleLabel: "主花",
  }),
  buildSpeciesStem("delphinium", {
    id: "blue-delphinium-basket-delphinium-2", stepIndex: "②", role: "secondary", roleLabel: "配花",
  }),
];

const STEMS_PINK_DANDELION_PRESERVED: readonly StemSpec[] = [
  buildSpeciesStem("dandelion-pink-preserved", {
    id: "pink-dandelion-preserved-dandelion-pink-preserved-1", stepIndex: "①", role: "main", roleLabel: "主花",
  }),
  buildSpeciesStem("gypsophila", {
    id: "pink-dandelion-preserved-gypsophila-2", stepIndex: "②", role: "secondary", roleLabel: "配花",
  }),
  buildSpeciesStem("eucalyptus-bleached", {
    id: "pink-dandelion-preserved-eucalyptus-bleached-3", stepIndex: "③", role: "foliage", roleLabel: "叶材",
  }),
];

const STEMS_BLACK_MANTA_BOUQUET: readonly StemSpec[] = [
  buildSpeciesStem("rose-manta", {
    id: "black-manta-bouquet-rose-manta-1", stepIndex: "①", role: "main", roleLabel: "主花",
  }),
];

const STEMS_PINK_PEONY_BASKET: readonly StemSpec[] = [
  buildSpeciesStem("peony-sarah", {
    id: "pink-peony-basket-peony-sarah-1", stepIndex: "①", role: "main", roleLabel: "主花",
  }),
];

/** 24 款 100% 平台 PGC 首批精选真实花束图鉴（全量对齐 mock/species.ts 63 款单花与 ASPCA 毒理校验） */
export const MOCK_BOUQUETS: readonly BouquetItem[] = [
  {
    id: "marigold-sculpture",
    shortName: "万寿菊雕塑花",
    name: "橘黄万寿菊雕塑感桌面花艺",
    stemsSummary: "橘黄万寿菊",
    coverImageKey: "tiaohua/bouquet-marigold-sculpture.jpg",
    form: "table",
    speciesIds: ["tagetes-marigold"],
    subFilters: ["gentle", "gift"],
    orb: ["#992D08", "#DEBCB0", "#7FA883"],
    toneLabel: "暖橘明黄",
    badgeText: "艺术桌花",
    badgeTone: "iris",
    sizeSpec: "桌面花艺 · 约 30×44cm",
    vaseLife: "瓶插花期 5–8 天",
    dailyLight: true,
    petSafe: false,
    recipeSummary: {
      main: "橘黄万寿菊",
      secondary: "",
      foliage: "",
    },
    aiReason: "橘橙与柠檬黄万寿菊叠出建筑感云团，单枝凌空探出打破对称，温暖明快又极具艺术感。",
    materialType: "fresh",
    clusterKey: "table::tagetes-marigold",
    wrappingPalette: "bare-stem",
    wrappingStyle: "french-minimal",
    shelfTier: "primary",
    plushiePlacement: "none",
    stems: STEMS_MARIGOLD_SCULPTURE,
  },
  {
    id: "tulip-moss-box",
    shortName: "粉郁金香花盒",
    name: "浅粉洋牡丹郁金香苔藓花园盒",
    stemsSummary: "浅粉洋牡丹 · 浅粉郁金香 · 浅黄跳舞兰",
    coverImageKey: "tiaohua/bouquet-tulip-moss-box.jpg",
    form: "box",
    speciesIds: ["ranunculus", "tulip", "oncidium-yellow"],
    subFilters: ["gentle", "gift"],
    orb: ["#2D2511", "#BCB9B3", "#7FA883"],
    toneLabel: "粉嫩苔藓",
    badgeText: "人气热选",
    badgeTone: "blush",
    sizeSpec: "方形亚克力花园盒 · 约 30×30cm",
    vaseLife: "保湿花泥 5–7 天",
    dailyLight: false,
    petSafe: false,
    recipeSummary: {
      main: "浅粉洋牡丹、浅粉郁金香",
      secondary: "浅黄跳舞兰",
      foliage: "",
    },
    aiReason: "粉嫩洋牡丹与郁金香错落破苔而出，明黄跳舞兰点亮清新春意。",
    materialType: "fresh",
    clusterKey: "box::ranunculus+tulip",
    wrappingPalette: "clear-acrylic",
    wrappingStyle: "acrylic-case",
    shelfTier: "primary",
    plushiePlacement: "none",
    stems: STEMS_TULIP_MOSS_BOX,
  },
  {
    id: "red-rose-wing-bucket",
    shortName: "红玫天使翼抱桶",
    name: "红玫瑰黑纱白羽天使翼抱抱桶",
    stemsSummary: "卡罗拉红玫瑰",
    coverImageKey: "tiaohua/bouquet-red-rose-wing-bucket.jpg",
    form: "bucket",
    speciesIds: ["rose-carola"],
    subFilters: ["gentle", "gift"],
    orb: ["#7E0413", "#D6AFB3", "#7FA883"],
    toneLabel: "丝绒红黑",
    badgeText: "人气爆款",
    badgeTone: "blush",
    sizeSpec: "大号 · 约 68×52cm",
    vaseLife: "花泥保鲜 5–7 天",
    dailyLight: false,
    petSafe: true,
    recipeSummary: {
      main: "卡罗拉红玫瑰",
      secondary: "",
      foliage: "",
    },
    aiReason: "二十余枝丝绒正红玫瑰聚成饱满爱心花冠，黑纱托底与洁白天使羽翼带来剧场级视觉冲击。",
    materialType: "fresh",
    clusterKey: "bucket::rose-carola",
    wrappingPalette: "dark-black",
    wrappingStyle: "hatbox-bucket",
    shelfTier: "primary",
    plushiePlacement: "none",
    stems: STEMS_RED_ROSE_WING_BUCKET,
  },
  {
    id: "pink-gerbera-leaf",
    shortName: "黑心粉菊叶裙束",
    name: "黑心粉非洲菊西瓜皮椒草叶裙手捧花",
    stemsSummary: "黑心重瓣粉非洲菊 · 白色满天星 · 西瓜皮椒草 · 一叶兰",
    coverImageKey: "tiaohua/bouquet-pink-gerbera-leaf.jpg",
    form: "bouquet",
    speciesIds: ["gerbera-black-eye-pink", "gypsophila", "peperomia-argyreia", "aspidistra-leaf"],
    subFilters: ["gentle"],
    orb: ["#D49AA8", "#ECE7E2", "#2F4A32"],
    toneLabel: "烟粉墨绿",
    badgeText: "人气热选",
    badgeTone: "lime",
    sizeSpec: "小中号 · 约 26×30cm",
    vaseLife: "瓶插花期 5–7 天",
    dailyLight: true,
    petSafe: false,
    recipeSummary: {
      main: "黑心重瓣粉非洲菊",
      secondary: "白色满天星",
      foliage: "西瓜皮椒草、一叶兰",
    },
    aiReason: "以烟粉黑心重瓣非洲菊撞色西瓜皮椒草条纹叶与折叠一叶兰叶裙，清新别致、层次紧凑。",
    materialType: "fresh",
    clusterKey: "bouquet::gerbera-black-eye-pink",
    wrappingPalette: "cream-white",
    wrappingStyle: "french-minimal",
    shelfTier: "primary",
    plushiePlacement: "none",
    stems: STEMS_PINK_GERBERA_LEAF,
  },
  {
    id: "white-orchid-vase",
    shortName: "白兰陶瓶桌花",
    name: "纯白蝴蝶兰粉棱陶瓶桌面花艺",
    stemsSummary: "白蝴蝶兰",
    coverImageKey: "tiaohua/bouquet-white-orchid-vase.jpg",
    form: "table",
    speciesIds: ["orchid"],
    subFilters: ["gentle", "gift", "long"],
    orb: ["#131720", "#B3B5B8", "#7FA883"],
    toneLabel: "豆沙素白",
    badgeText: "应季热选",
    badgeTone: "lime",
    sizeSpec: "瓶插桌花 · 约 26×38cm",
    vaseLife: "瓶插花期 7–14 天",
    dailyLight: true,
    petSafe: true,
    recipeSummary: {
      main: "白蝴蝶兰",
      secondary: "",
      foliage: "",
    },
    aiReason: "纯白蝴蝶兰聚拢成盈盈花球，落入豆沙粉竖棱陶瓷圆瓶，温润克制又治愈居室角落。",
    materialType: "fresh",
    clusterKey: "table::orchid",
    wrappingPalette: "blush-pink",
    wrappingStyle: "ceramic-vase",
    shelfTier: "primary",
    plushiePlacement: "none",
    stems: STEMS_WHITE_ORCHID_VASE,
  },
  {
    id: "pink-rose-basket",
    shortName: "粉玫褶筒编织篮",
    name: "粉荔枝玫瑰褶皱筒编织花篮",
    stemsSummary: "荔枝玫瑰 · 粉红雪山玫瑰",
    coverImageKey: "tiaohua/bouquet-pink-rose-basket.jpg",
    form: "basket",
    speciesIds: ["rose", "rose-pink-avalanche"],
    subFilters: ["gentle", "gift"],
    orb: ["#251710", "#B9B5B3", "#7FA883"],
    toneLabel: "柔粉原藤",
    badgeText: "人气热选",
    badgeTone: "blush",
    sizeSpec: "中大号 · 约 42×32cm",
    vaseLife: "瓶插花期 5–7 天",
    dailyLight: true,
    petSafe: true,
    recipeSummary: {
      main: "荔枝玫瑰、粉红雪山玫瑰",
      secondary: "",
      foliage: "",
    },
    aiReason: "粉荔枝与粉雪山玫瑰逐枝包裹在奶白褶筒里，细红粉双线结衬出高级甜感。",
    materialType: "fresh",
    clusterKey: "basket::rose+rose-pink-avalanche",
    wrappingPalette: "natural-rattan",
    wrappingStyle: "rattan-basket",
    shelfTier: "primary",
    plushiePlacement: "none",
    stems: STEMS_PINK_ROSE_BASKET,
  },
  {
    id: "champagne-orchid-bouquet",
    shortName: "奶香玫瑰蝶兰束",
    name: "奶油香槟玫瑰白蝴蝶兰圆花束",
    stemsSummary: "奶油泡泡多头玫瑰 · 香槟玫瑰 · 白蝴蝶兰",
    coverImageKey: "tiaohua/bouquet-champagne-orchid-bouquet.jpg",
    form: "bouquet",
    speciesIds: ["rose-cream-bubble", "rose-champagne", "orchid"],
    subFilters: ["gentle", "gift"],
    orb: ["#B59764", "#E7DECD", "#7FA883"],
    toneLabel: "奶油香槟",
    badgeText: "法式松弛",
    badgeTone: "soft",
    sizeSpec: "中号 · 约 34×42cm",
    vaseLife: "瓶插花期 6–9 天",
    dailyLight: true,
    petSafe: true,
    recipeSummary: {
      main: "奶油泡泡多头玫瑰、香槟玫瑰、白蝴蝶兰",
      secondary: "",
      foliage: "",
    },
    aiReason: "奶香玫瑰密聚成温润焦糖布丁圆球，两朵大白蝴蝶兰错落点出高级清透感。",
    materialType: "fresh",
    clusterKey: "bouquet::orchid+rose-champagne+rose-cream-bubble",
    wrappingPalette: "kraft-oat",
    wrappingStyle: "korean-matte",
    shelfTier: "primary",
    plushiePlacement: "none",
    stems: STEMS_CHAMPAGNE_ORCHID_BOUQUET,
  },
  {
    id: "red-rose-acrylic-box",
    shortName: "红玫瑰蝶兰盒",
    name: "红玫瑰白蝴蝶兰透明亚克力盒",
    stemsSummary: "卡罗拉红玫瑰 · 白蝴蝶兰",
    coverImageKey: "tiaohua/bouquet-red-rose-acrylic-box.jpg",
    form: "box",
    speciesIds: ["rose-carola", "orchid"],
    subFilters: ["gentle", "gift"],
    orb: ["#610514", "#CCAFB4", "#7FA883"],
    toneLabel: "红白摩登",
    badgeText: "应季爆款",
    badgeTone: "lime",
    sizeSpec: "方形透明亚克力礼盒 · 约 24×24cm",
    vaseLife: "保湿花泥 6–8 天",
    dailyLight: false,
    petSafe: true,
    recipeSummary: {
      main: "卡罗拉红玫瑰",
      secondary: "白蝴蝶兰",
      foliage: "",
    },
    aiReason: "丝绒红玫瑰与纯白蝴蝶兰于透亮方盒撞色，黑缎细带点睛摩登奢雅。",
    materialType: "fresh",
    clusterKey: "box::rose-carola",
    wrappingPalette: "clear-acrylic",
    wrappingStyle: "acrylic-case",
    shelfTier: "primary",
    plushiePlacement: "none",
    stems: STEMS_RED_ROSE_ACRYLIC_BOX,
  },
  {
    id: "noble-fir-bucket",
    shortName: "白绒结松抱抱桶",
    name: "诺贝松奶白毛绒结抱抱桶树",
    stemsSummary: "诺贝松枝",
    coverImageKey: "tiaohua/bouquet-noble-fir-bucket.jpg",
    form: "bucket",
    speciesIds: ["noble-fir"],
    subFilters: ["gentle", "gift", "long"],
    orb: ["#292D22", "#BBBCB8", "#7FA883"],
    toneLabel: "松绿奶白",
    badgeText: "冬日长青",
    badgeTone: "soft",
    sizeSpec: "中号 · 约 26×42cm",
    vaseLife: "鲜切松枝观赏 2–3 周",
    dailyLight: false,
    petSafe: false,
    recipeSummary: {
      main: "诺贝松枝",
      secondary: "",
      foliage: "",
    },
    aiReason: "鲜切诺贝松稳稳植于洁白抱抱桶，缀以米白针织大蝴蝶结、毛绒小熊与肉桂棒，柔软治愈。",
    materialType: "fresh",
    clusterKey: "bucket::noble-fir",
    wrappingPalette: "cream-white",
    wrappingStyle: "hatbox-bucket",
    shelfTier: "primary",
    plushiePlacement: "embedded",
    stems: STEMS_NOBLE_FIR_BUCKET,
  },
  {
    id: "calla-green-cascade",
    shortName: "白绿垂苋手捧",
    name: "白马蹄莲绿掌垂丝苋新娘手捧",
    stemsSummary: "白马蹄莲 · 绿掌 · 白蝴蝶兰 · 翠绿垂丝苋",
    coverImageKey: "tiaohua/bouquet-calla-green-cascade.jpg",
    form: "bouquet",
    speciesIds: ["calla", "anthurium-green", "orchid", "amaranthus-green"],
    subFilters: ["gentle", "gift"],
    orb: ["#13161F", "#B3B4B7", "#7FA883"],
    toneLabel: "极简白绿",
    badgeText: "极简白绿",
    badgeTone: "soft",
    sizeSpec: "瀑布手捧 · 约 32×62cm",
    vaseLife: "瓶插花期 5–7 天",
    dailyLight: false,
    petSafe: false,
    recipeSummary: {
      main: "白马蹄莲、绿掌",
      secondary: "白蝴蝶兰、翠绿垂丝苋",
      foliage: "",
    },
    aiReason: "白马蹄莲与翠绿安祖花利落交错，青绿垂丝苋如瀑布轻垂，自带极简现代婚礼美学。",
    materialType: "fresh",
    clusterKey: "bouquet::anthurium-green+calla",
    wrappingPalette: "bare-stem",
    wrappingStyle: "french-minimal",
    shelfTier: "primary",
    plushiePlacement: "none",
    stems: STEMS_CALLA_GREEN_CASCADE,
  },
  {
    id: "lavender-iris-mini",
    shortName: "浅紫鸢尾小束",
    name: "浅紫鸢尾极简迷你花束",
    stemsSummary: "浅紫荷兰鸢尾",
    coverImageKey: "tiaohua/bouquet-lavender-iris-mini.jpg",
    form: "mini",
    speciesIds: ["iris-lavender"],
    subFilters: ["gentle", "gift"],
    orb: ["#211411", "#B8B4B3", "#7FA883"],
    toneLabel: "浅紫素白",
    badgeText: "清透小束",
    badgeTone: "iris",
    sizeSpec: "迷你号 · 约 24×34cm",
    vaseLife: "瓶插花期 5–7 天",
    dailyLight: false,
    petSafe: false,
    recipeSummary: {
      main: "浅紫荷兰鸢尾",
      secondary: "",
      foliage: "",
    },
    aiReason: "几枝浅紫黄心荷兰鸢尾修长舒展，素白纸叠配淡紫缎带，一秒点亮沉闷阴雨天。",
    materialType: "fresh",
    clusterKey: "mini::iris-lavender",
    wrappingPalette: "lavender",
    wrappingStyle: "korean-matte",
    shelfTier: "primary",
    plushiePlacement: "none",
    stems: STEMS_LAVENDER_IRIS_MINI,
  },
  {
    id: "burgundy-anthurium-table",
    shortName: "酒红绿掌桌花",
    name: "酒红圆球菊绿掌现代雕塑桌花",
    stemsSummary: "酒红圆球菊 · 绿掌 · 蜜桃奶油大丽花",
    coverImageKey: "tiaohua/bouquet-burgundy-anthurium-table.jpg",
    form: "table",
    speciesIds: ["mum-burgundy-pompon", "anthurium-green", "dahlia-peach"],
    subFilters: ["gentle", "gift", "long"],
    orb: ["#470910", "#C4B0B3", "#7FA883"],
    toneLabel: "酒红森绿",
    badgeText: "现代雕塑",
    badgeTone: "iris",
    sizeSpec: "小中号 · 约 24×34cm",
    vaseLife: "瓶插花期 7–10 天",
    dailyLight: true,
    petSafe: false,
    recipeSummary: {
      main: "酒红圆球菊、绿掌",
      secondary: "蜜桃奶油大丽花",
      foliage: "",
    },
    aiReason: "酒红圆球菊沿弧线错落盛开，嫩绿安祖花一上一下勾勒现代雕塑感。",
    materialType: "fresh",
    clusterKey: "table::anthurium-green+mum-burgundy-pompon",
    wrappingPalette: "crimson-red",
    wrappingStyle: "ceramic-vase",
    shelfTier: "primary",
    plushiePlacement: "none",
    stems: STEMS_BURGUNDY_ANTHURIUM_TABLE,
  },
  {
    id: "ice-blue-rose-bouquet",
    shortName: "冰蓝白玫瑰捧花",
    name: "冰蓝雾纱白玫瑰飞燕草手捧花",
    stemsSummary: "雪山白玫瑰 · 浅蓝飞燕草",
    coverImageKey: "tiaohua/bouquet-ice-blue-rose-bouquet.jpg",
    form: "bouquet",
    speciesIds: ["rose-avalanche", "delphinium"],
    subFilters: ["gentle", "gift", "long"],
    orb: ["#17120E", "#B5B3B2", "#7FA883"],
    toneLabel: "冰蓝雪白",
    badgeText: "人气热选",
    badgeTone: "iris",
    sizeSpec: "中号 · 约 34×44cm",
    vaseLife: "瓶插花期 7–10 天",
    dailyLight: false,
    petSafe: false,
    recipeSummary: {
      main: "雪山白玫瑰",
      secondary: "浅蓝飞燕草",
      foliage: "",
    },
    aiReason: "雪山白玫瑰与浅蓝飞燕草错落亭亭，白华夫格纸叠一层冰蓝雪梨纸，清爽宛如海风拂面的午后。",
    materialType: "fresh",
    clusterKey: "bouquet::rose-avalanche",
    wrappingPalette: "pastel-blue",
    wrappingStyle: "organza-lace",
    shelfTier: "variant",
    plushiePlacement: "none",
    stems: STEMS_ICE_BLUE_ROSE_BOUQUET,
  },
  {
    id: "bunny-sweetpea-box",
    shortName: "藕粉兔香豌豆",
    name: "浅藕粉垂耳兔白香豌豆洋牡丹盒",
    stemsSummary: "浅粉洋牡丹 · 纯白香豌豆",
    coverImageKey: "tiaohua/bouquet-bunny-sweetpea-box.jpg",
    form: "box",
    speciesIds: ["ranunculus", "sweet-pea-white"],
    subFilters: ["gentle", "gift"],
    orb: ["#98837A", "#DED7D4", "#7FA883"],
    toneLabel: "藕粉奶白",
    badgeText: "生日热选",
    badgeTone: "blush",
    sizeSpec: "中号 · 约 34×38cm",
    vaseLife: "花泥养护 5–7 天",
    dailyLight: false,
    petSafe: false,
    recipeSummary: {
      main: "浅粉洋牡丹",
      secondary: "纯白香豌豆",
      foliage: "",
    },
    aiReason: "软萌浅藕粉垂耳兔趴靠白色方盒边缘，盒内盛满粉洋牡丹与雪白香豌豆，丝滑粉缎带系出满满拆礼物的雀跃感。",
    materialType: "fresh",
    clusterKey: "box::ranunculus",
    wrappingPalette: "cream-white",
    wrappingStyle: "hatbox-bucket",
    shelfTier: "primary",
    plushiePlacement: "embedded",
    stems: STEMS_BUNNY_SWEETPEA_BOX,
  },
  {
    id: "calla-arc-bouquet",
    shortName: "弧线白马蹄莲",
    name: "纯白马蹄莲弧线臂捧新娘花",
    stemsSummary: "白马蹄莲",
    coverImageKey: "tiaohua/bouquet-calla-arc-bouquet.jpg",
    form: "bouquet",
    speciesIds: ["calla"],
    subFilters: ["gentle", "gift"],
    orb: ["#9F9C92", "#E0DFDC", "#7FA883"],
    toneLabel: "素白清绿",
    badgeText: "极简清冷",
    badgeTone: "soft",
    sizeSpec: "中号臂捧 · 约 24×54cm",
    vaseLife: "瓶插花期 5–7 天",
    dailyLight: true,
    petSafe: false,
    recipeSummary: {
      main: "白马蹄莲",
      secondary: "",
      foliage: "",
    },
    aiReason: "修长白马蹄莲顺着自然茎弧倾泻而下，利落极简，手持或横卧皆有雕塑美感。",
    materialType: "fresh",
    clusterKey: "bouquet::calla",
    wrappingPalette: "bare-stem",
    wrappingStyle: "french-minimal",
    shelfTier: "variant",
    plushiePlacement: "none",
    stems: STEMS_CALLA_ARC_BOUQUET,
  },
  {
    id: "pink-yellow-tulip-mini",
    shortName: "粉黄郁金香小束",
    name: "粉黄郁金香极简白纸迷你束",
    stemsSummary: "浅粉郁金香 · 奶黄郁金香",
    coverImageKey: "tiaohua/bouquet-pink-yellow-tulip-mini.jpg",
    form: "mini",
    speciesIds: ["tulip", "tulip-yellow"],
    subFilters: ["gentle", "gift"],
    orb: ["#231712", "#B9B5B3", "#7FA883"],
    toneLabel: "粉黄奶油",
    badgeText: "春日小束",
    badgeTone: "blush",
    sizeSpec: "迷你小号 · 约 26×38cm",
    vaseLife: "瓶插花期 4–6 天",
    dailyLight: true,
    petSafe: false,
    recipeSummary: {
      main: "浅粉郁金香",
      secondary: "奶黄郁金香",
      foliage: "",
    },
    aiReason: "浅粉与奶黄双色郁金香错落挺立，极简白纸一裹便自带清爽甜美的春日呼吸感。",
    materialType: "fresh",
    clusterKey: "mini::tulip",
    wrappingPalette: "cream-white",
    wrappingStyle: "korean-matte",
    shelfTier: "primary",
    plushiePlacement: "none",
    stems: STEMS_PINK_YELLOW_TULIP_MINI,
  },
  {
    id: "black-cone-red-rose",
    shortName: "黑杯红玫小束",
    name: "红玫瑰哑光黑锥杯迷你花束",
    stemsSummary: "卡罗拉红玫瑰",
    coverImageKey: "tiaohua/bouquet-black-cone-red-rose.jpg",
    form: "mini",
    speciesIds: ["rose-carola"],
    subFilters: ["gentle", "gift"],
    orb: ["#460611", "#C4AFB3", "#7FA883"],
    toneLabel: "哑黑红玫",
    badgeText: "轻礼心动",
    badgeTone: "soft",
    sizeSpec: "迷你手提杯束 · 约 18×32cm",
    vaseLife: "保湿花泥 5–7 天",
    dailyLight: false,
    petSafe: true,
    recipeSummary: {
      main: "卡罗拉红玫瑰",
      secondary: "",
      foliage: "",
    },
    aiReason: "深红玫瑰从极简哑黑锥杯盛开，小巧吸睛，单手轻拎仪式感刚好。",
    materialType: "fresh",
    clusterKey: "mini::rose-carola",
    wrappingPalette: "dark-black",
    wrappingStyle: "korean-matte",
    shelfTier: "variant",
    plushiePlacement: "none",
    stems: STEMS_BLACK_CONE_RED_ROSE,
  },
  {
    id: "manta-oat-bouquet",
    shortName: "灰紫燕麦花束",
    name: "曼塔玫瑰雾紫绣球燕麦纸花束",
    stemsSummary: "曼塔玫瑰 · 雾蓝绣球 · 浅粉郁金香 · 浅紫白铁线莲 · 雪柳",
    coverImageKey: "tiaohua/bouquet-manta-oat-bouquet.jpg",
    form: "bouquet",
    speciesIds: ["rose-manta", "hydrangea", "tulip", "clematis-lavender", "spiraea"],
    subFilters: ["gentle", "gift"],
    orb: ["#20324A", "#B8BDC5", "#7FA883"],
    toneLabel: "烟灰雾紫",
    badgeText: "低饱和复古",
    badgeTone: "iris",
    sizeSpec: "中大号 · 约 38×45cm",
    vaseLife: "瓶插花期 5–7 天",
    dailyLight: false,
    petSafe: false,
    recipeSummary: {
      main: "曼塔玫瑰、雾蓝绣球",
      secondary: "浅粉郁金香、浅紫白铁线莲",
      foliage: "雪柳",
    },
    aiReason: "灰紫曼塔玫瑰搭雾紫绣球与粉郁金香，燕麦麻点纸烘出静谧复古氛围。",
    materialType: "fresh",
    clusterKey: "bouquet::hydrangea+rose-manta",
    wrappingPalette: "lavender",
    wrappingStyle: "korean-matte",
    shelfTier: "primary",
    plushiePlacement: "none",
    stems: STEMS_MANTA_OAT_BOUQUET,
  },
  {
    id: "pink-orchid-pot",
    shortName: "粉蝴蝶兰盆景",
    name: "浅粉蝴蝶兰白瓷浮雕盆栽摆件",
    stemsSummary: "浅粉蝴蝶兰",
    coverImageKey: "tiaohua/bouquet-pink-orchid-pot.jpg",
    form: "table",
    speciesIds: ["orchid-pink"],
    subFilters: ["gentle", "gift", "long"],
    orb: ["#241613", "#B9B4B3", "#7FA883"],
    toneLabel: "浅粉白瓷",
    badgeText: "送长辈首选",
    badgeTone: "blush",
    sizeSpec: "桌面盆景 · 约 32×48cm",
    vaseLife: "活株花期 30–60 天",
    dailyLight: true,
    petSafe: true,
    recipeSummary: {
      main: "浅粉蝴蝶兰",
      secondary: "",
      foliage: "",
    },
    aiReason: "柔粉蝴蝶兰双株高低成势，白瓷祥云盆清雅耐看，长久陪伴案头时光。",
    materialType: "fresh",
    clusterKey: "table::orchid-pink",
    wrappingPalette: "cream-white",
    wrappingStyle: "ceramic-vase",
    shelfTier: "primary",
    plushiePlacement: "none",
    stems: STEMS_PINK_ORCHID_POT,
  },
  {
    id: "white-rose-ribbon-box",
    shortName: "黑结白玫瑰花盒",
    name: "白玫瑰白羽黑丝带素白花盒",
    stemsSummary: "雪山白玫瑰",
    coverImageKey: "tiaohua/bouquet-white-rose-ribbon-box.jpg",
    form: "box",
    speciesIds: ["rose-avalanche"],
    subFilters: ["gentle", "gift", "long"],
    orb: ["#1E1412", "#B7B4B3", "#7FA883"],
    toneLabel: "黑白极简",
    badgeText: "清冷礼盒",
    badgeTone: "soft",
    sizeSpec: "中号 · 约 28×42cm",
    vaseLife: "瓶插花期 7–10 天",
    dailyLight: false,
    petSafe: true,
    recipeSummary: {
      main: "雪山白玫瑰",
      secondary: "",
      foliage: "",
    },
    aiReason: "纯白雪山玫瑰配轻盈白鸵鸟羽静卧素白方盒，墨黑细丝带勾勒利落线条，清冷克制又高级耐看。",
    materialType: "fresh",
    clusterKey: "box::rose-avalanche",
    wrappingPalette: "cream-white",
    wrappingStyle: "hatbox-bucket",
    shelfTier: "primary",
    plushiePlacement: "none",
    stems: STEMS_WHITE_ROSE_RIBBON_BOX,
  },
  {
    id: "blue-delphinium-basket",
    shortName: "蓝飞燕白玫篮",
    name: "冰蓝飞燕草白玫瑰藤编篮",
    stemsSummary: "雪山白玫瑰 · 浅蓝飞燕草",
    coverImageKey: "tiaohua/bouquet-blue-delphinium-basket.jpg",
    form: "basket",
    speciesIds: ["rose-avalanche", "delphinium"],
    subFilters: ["gentle", "gift"],
    orb: ["#B6B29A", "#E8E6DF", "#7FA883"],
    toneLabel: "晴空蓝白",
    badgeText: "明亮治愈",
    badgeTone: "iris",
    sizeSpec: "小号 · 约 24×24cm",
    vaseLife: "花泥养护 5–7 天",
    dailyLight: false,
    petSafe: false,
    recipeSummary: {
      main: "雪山白玫瑰",
      secondary: "浅蓝飞燕草",
      foliage: "",
    },
    aiReason: "绵密雪山白玫瑰盛满编织小圆篮，点点冰蓝飞燕草轻逸跃出，像晴空里漂浮的白云。",
    materialType: "fresh",
    clusterKey: "basket::rose-avalanche",
    wrappingPalette: "natural-rattan",
    wrappingStyle: "rattan-basket",
    shelfTier: "variant",
    plushiePlacement: "none",
    stems: STEMS_BLUE_DELPHINIUM_BASKET,
  },
  {
    id: "pink-dandelion-preserved",
    shortName: "粉羽绒球永生束",
    name: "粉绒蒲公英漂白尤加利羽饰永生手捧",
    stemsSummary: "干花粉绒蒲公英 · 白色满天星 · 漂白永生尤加利",
    coverImageKey: "tiaohua/bouquet-pink-dandelion-preserved.jpg",
    form: "bouquet",
    speciesIds: ["dandelion-pink-preserved", "gypsophila", "eucalyptus-bleached"],
    subFilters: ["gentle", "long"],
    orb: ["#ECC8C4", "#F4EFEA", "#C9BEB4"],
    toneLabel: "奶粉雾白",
    badgeText: "永生干花",
    badgeTone: "iris",
    sizeSpec: "小中号 · 约 25×36cm",
    vaseLife: "干花/永生观赏期 6–12 个月",
    dailyLight: false,
    petSafe: false,
    recipeSummary: {
      main: "干花粉绒蒲公英",
      secondary: "白色满天星",
      foliage: "漂白永生尤加利",
    },
    aiReason: "粉绒蒲公英干花球配漂白尤加利与满天星，蓬松轻盈且可长期陈列。",
    materialType: "dried-preserved",
    clusterKey: "bouquet::dandelion-pink-preserved",
    wrappingPalette: "cream-white",
    wrappingStyle: "faux-fur",
    shelfTier: "primary",
    plushiePlacement: "none",
    stems: STEMS_PINK_DANDELION_PRESERVED,
  },
  {
    id: "black-manta-bouquet",
    shortName: "黑纸曼塔玫瑰束",
    name: "黑纸曼塔玫瑰白羽复古手捧花",
    stemsSummary: "曼塔玫瑰",
    coverImageKey: "tiaohua/bouquet-black-manta-bouquet.jpg",
    form: "bouquet",
    speciesIds: ["rose-manta"],
    subFilters: ["gentle", "gift", "long"],
    orb: ["#251612", "#B9B4B3", "#7FA883"],
    toneLabel: "酷黑烟粉",
    badgeText: "复古高级",
    badgeTone: "soft",
    sizeSpec: "中号 · 约 36×44cm",
    vaseLife: "瓶插花期 7–10 天",
    dailyLight: false,
    petSafe: true,
    recipeSummary: {
      main: "曼塔玫瑰",
      secondary: "",
      foliage: "",
    },
    aiReason: "低饱和烟熏粉曼塔玫瑰陷进酷黑压纹纸中，蓬松白羽毛与米白细缎带轻轻勾边，复古高级感满分。",
    materialType: "fresh",
    clusterKey: "bouquet::rose-manta",
    wrappingPalette: "dark-black",
    wrappingStyle: "korean-matte",
    shelfTier: "primary",
    plushiePlacement: "none",
    stems: STEMS_BLACK_MANTA_BOUQUET,
  },
  {
    id: "pink-peony-basket",
    shortName: "粉芍药藤编篮",
    name: "浅粉重瓣芍药奶白藤编圆篮",
    stemsSummary: "莎拉粉芍药",
    coverImageKey: "tiaohua/bouquet-pink-peony-basket.jpg",
    form: "basket",
    speciesIds: ["peony-sarah"],
    subFilters: ["gentle", "gift"],
    orb: ["#974961", "#DEC5CC", "#7FA883"],
    toneLabel: "柔粉奶白",
    badgeText: "春季限定",
    badgeTone: "lime",
    sizeSpec: "中号 · 约 34×32cm",
    vaseLife: "花泥养护 5–7 天",
    dailyLight: false,
    petSafe: false,
    recipeSummary: {
      main: "莎拉粉芍药",
      secondary: "",
      foliage: "",
    },
    aiReason: "十余枝渐层粉芍药饱满绽放于白色藤编圆篮之中，垂落奶白宽缎带，自带松弛而庄重的客厅仪式感。",
    materialType: "fresh",
    clusterKey: "basket::peony-sarah",
    wrappingPalette: "cream-white",
    wrappingStyle: "rattan-basket",
    shelfTier: "primary",
    plushiePlacement: "none",
    stems: STEMS_PINK_PEONY_BASKET,
  },
];

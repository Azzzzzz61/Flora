Page({
  data: {
    title: '用户协议与隐私政策',
  },

  onLoad(options: Record<string, string | undefined>) {
    const doc = options.doc;
    this.setData({
      title: doc === 'privacy' ? '《隐私政策》' : '《用户协议》',
    });
  },
});

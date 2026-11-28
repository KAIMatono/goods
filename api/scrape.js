// api/scrape.js
export default async function handler(req, res) {
  // 允許跨域請求
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const { url } = req.query;
  if (!url) {
    return res.status(400).json({ error: '請提供網址' });
  }

  try {
    const response = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept-Language': 'ja,zh-TW;q=0.9,en;q=0.8'
      }
    });

    if (!response.ok) {
      throw new Error(`無法讀取網頁 (狀態碼: ${response.status})`);
    }

    const html = await response.text();
    const baseUrl = new URL(url).origin;
    const items = [];

    // 輔助函式：補全相對路徑圖片
    const resolveUrl = (src) => {
      if (!src) return '';
      if (src.startsWith('http')) return src;
      if (src.startsWith('//')) return 'https:' + src;
      return baseUrl + (src.startsWith('/') ? '' : '/') + src;
    };

    // 1. 嘗試抓取列表頁的多個商品區塊 (常見於官方商店商品一覽頁)
    // 匹配常見的商品卡片結構 (li 或 div 包含圖片與 ¥/円 價格)
    const blockRegex = /<(?:li|div|article)[^>]*class="[^"]*(?:item|product|goods)[^"]*"[^>]*>([\s\S]*?)<\/(?:li|div|article)>/gi;
    let match;
    const seenNames = new Set();

    while ((match = blockRegex.exec(html)) !== null) {
      const block = match[1];
      // 找價格 (例如 ¥2,500 或 2,500円)
      const priceMatch = block.match(/(?:¥|￥)\s*([0-9,]+)|([0-9,]+)\s*円/);
      // 找圖片
      const imgMatch = block.match(/<img[^>]+(?:data-src|src)="([^"]+)"/i);
      // 找標題 (alt 或標題標籤)
      const titleMatch = block.match(/<(?:p|h[2-5]|div|span)[^>]*class="[^"]*(?:name|title|txt)[^"]*"[^>]*>([\s\S]*?)<\/(?:p|h[2-5]|div|span)>/i)
                      || block.match(/alt="([^"]+)"/i);

      if (priceMatch && titleMatch) {
        const rawPrice = (priceMatch[1] || priceMatch[2]).replace(/,/g, '');
        const price = parseInt(rawPrice, 10);
        const name = titleMatch[1].replace(/<[^>]+>/g, '').trim();
        const image = imgMatch ? resolveUrl(imgMatch[1]) : '';

        if (name && price > 0 && !seenNames.has(name) && name.length < 120) {
          seenNames.add(name);
          items.push({ name, priceJpy: price, imageUrl: image });
        }
      }
    }

    // 2. 如果列表抓不到，改抓「單一商品詳情頁」的 Meta / 標題 / 價格
    if (items.length === 0) {
      const ogTitle = html.match(/<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i);
      const titleTag = html.match(/<title>([\s\S]*?)<\/title>/i);
      const ogImage = html.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/i);
      const priceMatch = html.match(/(?:¥|￥)\s*([0-9,]+)|([0-9,]+)\s*円/);

      let name = ogTitle ? ogTitle[1] : (titleTag ? titleTag[1] : '');
      name = name.split('|')[0].split('｜')[0].trim();
      const price = priceMatch ? parseInt((priceMatch[1] || priceMatch[2]).replace(/,/g, ''), 10) : 0;
      const imageUrl = ogImage ? resolveUrl(ogImage[1]) : '';

      if (name) {
        items.push({ name, priceJpy: price || 0, imageUrl });
      }
    }

    if (items.length === 0) {
      return res.status(422).json({
        error: '未能自動辨識商品資訊（可能需要登入或為動態載入頁面），請改用下方手動補充。'
      });
    }

    return res.status(200).json({ items });
  } catch (error) {
    return res.status(500).json({ error: error.message || '抓取過程發生錯誤' });
  }
}

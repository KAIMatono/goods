// api/scrape.js
export default async function handler(req, res) {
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

  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'Accept-Language': 'ja,zh-TW;q=0.9,en;q=0.8'
  };

  const baseUrl = new URL(url).origin;
  const resolveUrl = (src) => {
    if (!src) return '';
    if (src.startsWith('http')) return src;
    if (src.startsWith('//')) return 'https:' + src;
    return baseUrl + (src.startsWith('/') ? '' : '/') + src;
  };

  // 解析單一商品詳情頁的函式（含名稱、價格、圖片、尺寸/款式）
  const parseDetailHtml = (html) => {
    const ignoreWords = ['選択してください', '選択', '数量', '個数', '在庫', 'SOLD OUT', '品切れ', 'カート'];
    const opts = new Set();

    // 1. 抓取 <select> 下拉選單內的尺寸或款式
    const selectMatches = html.matchAll(/<select[^>]*(?:classcategory|size|type|kind|option)[^>]*>([\s\S]*?)<\/select>/gi);
    for (const sm of selectMatches) {
      const optionMatches = sm[1].matchAll(/<option[^>]*>([\s\S]*?)<\/option>/gi);
      for (const om of optionMatches) {
        let text = om[1].replace(/<[^>]+>/g, '').trim();
        text = text.replace(/\s*[\(（](?:在庫|残り|SOLD|品切).*?[\)）]/gi, '').trim();
        if (text && text.length <= 35 && !ignoreWords.some(w => text.includes(w)) && !/^\d+$/.test(text)) {
          opts.add(text);
        }
      }
    }

    // 2. 若無 select，嘗試抓取規格表格或單選標籤 (S / M / L / XL 或成員名)
    if (opts.size === 0) {
      const specMatches = html.matchAll(/<(?:td|th|label|span|li)[^>]*class="[^"]*(?:size|spec|classcategory|kind)[^"]*"[^>]*>([\s\S]*?)<\/(?:td|th|label|span|li)>/gi);
      for (const sp of specMatches) {
        const text = sp[1].replace(/<[^>]+>/g, '').trim();
        if (text && text.length <= 30 && !ignoreWords.some(w => text.includes(w))) {
          opts.add(text);
        }
      }
    }

    const ogTitle = html.match(/<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i);
    const h1Title = html.match(/<h[1-3][^>]*class="[^"]*(?:name|title|goods)[^"]*"[^>]*>([\s\S]*?)<\/h[1-3]>/i);
    const titleTag = html.match(/<title>([\s\S]*?)<\/title>/i);
    const ogImage = html.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/i);
    const priceMatch = html.match(/(?:¥|￥)\s*([0-9,]+)|([0-9,]+)\s*円/);

    let name = h1Title ? h1Title[1].replace(/<[^>]+>/g, '') : (ogTitle ? ogTitle[1] : (titleTag ? titleTag[1] : ''));
    name = name.split('|')[0].split('｜')[0].replace(/&amp;/g, '&').trim();
    const priceJpy = priceMatch ? parseInt((priceMatch[1] || priceMatch[2]).replace(/,/g, ''), 10) : 0;
    const imageUrl = ogImage ? resolveUrl(ogImage[1]) : '';

    return {
      name,
      priceJpy,
      imageUrl,
      options: Array.from(opts)
    };
  };

  try {
    const response = await fetch(url, { headers });
    if (!response.ok) {
      throw new Error(`無法讀取網頁 (狀態碼: ${response.status})`);
    }

    const html = await response.text();
    const isListPage = url.includes('list.php') || url.includes('category_id=');

    // 如果是分類列表頁（如 list.php?category_id=5408）
    if (isListPage) {
      // 找出頁面上所有不重複的商品詳情頁連結 (detail.php?product_id=xxx)
      const linkMatches = html.matchAll(/href="([^"]*products\/detail\.php\?[^"]*product_id=\d+[^"]*)"/gi);
      const detailUrls = new Set();

      for (const m of linkMatches) {
        // 清理 HTML 實體字元（例如 &amp; -> &）並轉為完整網址
        const cleanHref = m[1].replace(/&amp;/g, '&');
        // 只保留純粹的 product_id 網址，避免同一商品因不同參數重複抓
        const idMatch = cleanHref.match(/product_id=(\d+)/);
        if (idMatch) {
          const fullUrl = new URL(cleanHref, url);
          detailUrls.add(`${fullUrl.origin}${fullUrl.pathname}?product_id=${idMatch[1]}`);
        }
      }

      // 限制單次最多並行抓取 25 項商品，避免超過 Vercel 10 秒執行限制
      const targetUrls = Array.from(detailUrls).slice(0, 25);

      if (targetUrls.length > 0) {
        const results = await Promise.all(
          targetUrls.map(async (dUrl) => {
            try {
              const resDetail = await fetch(dUrl, { headers });
              if (!resDetail.ok) return null;
              const dHtml = await resDetail.text();
              const parsed = parseDetailHtml(dHtml);
              return parsed.name && parsed.priceJpy > 0 ? parsed : null;
            } catch {
              return null;
            }
          })
        );

        const items = results.filter(Boolean);
        if (items.length > 0) {
          return res.status(200).json({ items });
        }
      }
    }

    // 單一商品詳情頁（或列表頁無 detail 連結時的備援）
    const singleItem = parseDetailHtml(html);
    if (singleItem.name) {
      return res.status(200).json({ items: [singleItem] });
    }

    return res.status(422).json({
      error: '未能自動辨識商品資訊，請確認該分類頁面是否有公開商品，或改用下方手動補充。'
    });
  } catch (error) {
    return res.status(500).json({ error: error.message || '抓取過程發生錯誤' });
  }
}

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
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'ja,zh-TW;q=0.9,en;q=0.8'
  };

  const baseUrl = new URL(url).origin;
  const resolveUrl = (src) => {
    if (!src) return '';
    if (src.startsWith('http')) return src;
    if (src.startsWith('//')) return 'https:' + src;
    return baseUrl + (src.startsWith('/') ? '' : '/') + src;
  };

  const decodeEntities = (str) => {
    return str
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#039;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/\s+/g, ' ')
      .trim();
  };

  // 解析單一商品詳情頁（名稱、日幣價格、圖片、尺寸/款式）
  const parseDetailHtml = (html) => {
    const ignoreWords = ['選択してください', '選択', '数量', '個数', '在庫', 'SOLD OUT', '品切れ', 'カート', 'お気に入り'];
    const invalidTitles = ['商品說明', '商品説明', '商品詳細', '櫻坂46 OFFICIAL GOODS STORE', 'Sakurazaka46'];
    const opts = new Set();

    // 1. 抓取 <select> 下拉選單內的尺寸或款式
    const selectMatches = html.matchAll(/<select[^>]*>([\s\S]*?)<\/select>/gi);
    for (const sm of selectMatches) {
      const selectAttr = sm[0].toLowerCase();
      // 排除明顯是數量或排序的 select
      if (selectAttr.includes('quantity') || selectAttr.includes('sort') || selectAttr.includes('pageno')) {
        continue;
      }
      const optionMatches = sm[1].matchAll(/<option[^>]*>([\s\S]*?)<\/option>/gi);
      for (const om of optionMatches) {
        let text = decodeEntities(om[1].replace(/<[^>]+>/g, ''));
        text = text.replace(/\s*[\(（](?:在庫|残り|SOLD|品切|あり|なし).*?[\)）]/gi, '').trim();
        if (
          text &&
          text.length <= 35 &&
          !ignoreWords.some(w => text.includes(w)) &&
          !/^\d+$/.test(text)
        ) {
          opts.add(text);
        }
      }
    }

    // 2. 若無 select，嘗試抓取規格標籤 / 按鈕
    if (opts.size === 0) {
      const specMatches = html.matchAll(/<(?:td|th|label|span|li|button)[^>]*class="[^"]*(?:size|spec|classcategory|kind|variation|sku)[^"]*"[^>]*>([\s\S]*?)<\/(?:td|th|label|span|li|button)>/gi);
      for (const sp of specMatches) {
        const text = decodeEntities(sp[1].replace(/<[^>]+>/g, ''));
        if (text && text.length <= 30 && !ignoreWords.some(w => text.includes(w))) {
          opts.add(text);
        }
      }
    }

    // 3. 抓取真實商品名稱：先找常見商品名稱區塊，再看 og:title，最後才看 title（並排除「商品說明」等無效字）
    const candidateNames = [];

    const goodsNameMatches = html.matchAll(/<(?:h1|h2|h3|p|div|span)[^>]*class="[^"]*(?:goods[_-]?name|product[_-]?name|item[_-]?name|detail[_-]?name)[^"]*"[^>]*>([\s\S]*?)<\/(?:h1|h2|h3|p|div|span)>/gi);
    for (const gm of goodsNameMatches) {
      const cleaned = decodeEntities(gm[1].replace(/<[^>]+>/g, ''));
      if (cleaned) candidateNames.push(cleaned);
    }

    const ogTitleMatch = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)
                      || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i);
    if (ogTitleMatch) {
      candidateNames.push(decodeEntities(ogTitleMatch[1]));
    }

    const titleTagMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (titleTagMatch) {
      candidateNames.push(decodeEntities(titleTagMatch[1]));
    }

    let name = '';
    for (let cand of candidateNames) {
      cand = cand.split('|')[0].split('｜')[0].split(' - 櫻坂46')[0].trim();
      if (
        cand &&
        cand.length >= 2 &&
        !invalidTitles.includes(cand) &&
        !cand.includes('商品說明') &&
        !cand.includes('商品説明')
      ) {
        name = cand;
        break;
      }
    }

    // 4. 抓取日幣價格（優先找含稅 / 價格區塊，其次全文 ¥ / 円）
    const priceBlockMatch = html.match(/(?:販売価格|価格|price)[^0-9¥￥]{0,40}(?:¥|￥)?\s*([0-9,]{2,7})\s*(?:円|税込)?/i);
    const anyPriceMatch = html.match(/(?:¥|￥)\s*([0-9,]{2,7})|([0-9,]{2,7})\s*円/);
    const rawPrice = priceBlockMatch
      ? priceBlockMatch[1]
      : (anyPriceMatch ? (anyPriceMatch[1] || anyPriceMatch[2]) : '0');
    const priceJpy = parseInt(String(rawPrice).replace(/,/g, ''), 10) || 0;

    // 5. 抓取主圖
    const ogImageMatch = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)
                      || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
    const mainImgMatch = html.match(/<img[^>]+(?:class|id)="[^"]*(?:main|goods|product|detail)[^"]*"[^>]+(?:data-src|src)="([^"]+)"/i);
    const imageUrl = ogImageMatch
      ? resolveUrl(decodeEntities(ogImageMatch[1]))
      : (mainImgMatch ? resolveUrl(decodeEntities(mainImgMatch[1])) : '');

    return {
      name,
      priceJpy,
      imageUrl,
      options: Array.from(opts)
    };
  };

  // 分批並行抓取，避免一次送太多請求被擋或逾時
  async function fetchInBatches(urls, batchSize = 6) {
    const results = [];
    for (let i = 0; i < urls.length; i += batchSize) {
      const chunk = urls.slice(i, i + batchSize);
      const chunkResults = await Promise.all(
        chunk.map(async (dUrl) => {
          try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 7000);
            const resDetail = await fetch(dUrl, { headers, signal: controller.signal });
            clearTimeout(timer);
            if (!resDetail.ok) return null;
            const dHtml = await resDetail.text();
            const parsed = parseDetailHtml(dHtml);
            return parsed.name && parsed.priceJpy > 0 ? parsed : null;
          } catch {
            return null;
          }
        })
      );
      results.push(...chunkResults.filter(Boolean));
    }
    return results;
  }

  try {
    const response = await fetch(url, { headers });
    if (!response.ok) {
      throw new Error(`無法讀取網頁 (狀態碼: ${response.status})`);
    }

    const html = await response.text();
    const isListPage = url.includes('list.php') || url.includes('category_id=');

    if (isListPage) {
      // 支援多種 detail 連結寫法（相對路徑、絕對路徑、跳轉參數等）
      const linkMatches = html.matchAll(/href=["']([^"']*detail\.php[^"']*product_id=\d+[^"']*)["']/gi);
      const detailUrls = new Set();

      for (const m of linkMatches) {
        const cleanHref = decodeEntities(m[1]);
        const idMatch = cleanHref.match(/product_id=(\d+)/);
        if (idMatch) {
          const fullUrl = new URL(cleanHref, url);
          detailUrls.add(`${fullUrl.origin}${fullUrl.pathname}?product_id=${idMatch[1]}`);
        }
      }

      // 放寬上限到 60 筆，並以分批方式抓取
      const targetUrls = Array.from(detailUrls).slice(0, 60);

      if (targetUrls.length > 0) {
        const items = await fetchInBatches(targetUrls, 6);
        if (items.length > 0) {
          return res.status(200).json({
            items,
            meta: { foundLinks: targetUrls.length, parsedItems: items.length }
          });
        }
      }
    }

    // 單一商品詳情頁或備援
    const singleItem = parseDetailHtml(html);
    if (singleItem.name) {
      return res.status(200).json({ items: [singleItem] });
    }

    return res.status(422).json({
      error: '未能自動辨識商品資訊，請確認頁面是否有公開商品，或改用下方手動補充。'
    });
  } catch (error) {
    return res.status(500).json({ error: error.message || '抓取過程發生錯誤' });
  }
}

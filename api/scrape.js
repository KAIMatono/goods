// api/scrape.js
export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const { url, limit = '100' } = req.query;
  if (!url) {
    return res.status(400).json({ error: '請提供網址' });
  }

  const maxItems = Math.min(Math.max(parseInt(limit, 10) || 100, 1), 100);

  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'ja,zh-TW;q=0.9,en;q=0.8'
  };

  const decodeEntities = (str) => {
    return String(str || '')
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#039;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/\s+/g, ' ')
      .trim();
  };

  const resolveUrl = (src, base) => {
    if (!src) return '';
    const clean = decodeEntities(src);
    if (clean.startsWith('http')) return clean;
    if (clean.startsWith('//')) return 'https:' + clean;
    try {
      return new URL(clean, base).href;
    } catch {
      return '';
    }
  };

  // 尺寸/規格萃取
  const extractOptions = (html) => {
    const ignoreWords = [
      '選択してください', '選択', '数量', '個数', '在庫', 'SOLD OUT',
      '品切れ', 'カート', 'お気に入り', 'サイズガイド', 'サイズ表'
    ];
    const sizePattern = /^(?:XXS|XS|S|M|L|XL|2XL|3XL|XXL|XXXL|FREE|F|ONESIZE|ONE SIZE)$/i;
    const opts = new Set();

    const addCleanOption = (raw) => {
      let text = decodeEntities(String(raw || '').replace(/<[^>]+>/g, ' '));
      text = text.replace(/\s*[\(（](?:在庫|残り|SOLD|品切|あり|なし|△|×|○).*?[\)）]/gi, '').trim();
      if (!text || text.length > 35) return;
      if (ignoreWords.some(w => text.includes(w))) return;
      if (/^\d+$/.test(text)) return;
      opts.add(text);
    };

    const selectMatches = html.matchAll(/<select[^>]*>([\s\S]*?)<\/select>/gi);
    for (const sm of selectMatches) {
      const attr = sm[0].toLowerCase();
      if (attr.includes('quantity') || attr.includes('sort') || attr.includes('pageno') || attr.includes('disp_number')) {
        continue;
      }
      for (const om of sm[1].matchAll(/<option[^>]*>([\s\S]*?)<\/option>/gi)) {
        addCleanOption(om[1]);
      }
    }

    if (opts.size === 0) {
      const tagMatches = html.matchAll(/<(?:td|th|label|span|li|button|a|div)[^>]*>([\s\S]*?)<\/(?:td|th|label|span|li|button|a|div)>/gi);
      for (const tm of tagMatches) {
        const inner = tm[1].replace(/<[^>]+>/g, '').trim();
        if (sizePattern.test(inner)) {
          opts.add(inner.toUpperCase());
        }
      }
    }

    if (opts.size === 0) {
      const scriptMatches = html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi);
      for (const sc of scriptMatches) {
        const foundSizes = sc[1].matchAll(/["'](XXS|XS|S|M|L|XL|2XL|3XL|XXL|FREE)["']/gi);
        for (const fs of foundSizes) {
          opts.add(fs[1].toUpperCase());
        }
      }
    }

    return Array.from(opts);
  };

  // 解析單一商品詳情頁
  const parseDetailHtml = (html, pageUrl) => {
    const invalidTitles = ['商品說明', '商品説明', '商品詳細', '櫻坂46 OFFICIAL GOODS STORE', 'Sakurazaka46'];
    const candidateNames = [];

    const goodsNameMatches = html.matchAll(/<(?:h1|h2|h3|p|div|span)[^>]*class="[^"]*(?:goods[_-]?name|product[_-]?name|item[_-]?name|detail[_-]?name)[^"]*"[^>]*>([\s\S]*?)<\/(?:h1|h2|h3|p|div|span)>/gi);
    for (const gm of goodsNameMatches) {
      const cleaned = decodeEntities(gm[1].replace(/<[^>]+>/g, ''));
      if (cleaned) candidateNames.push(cleaned);
    }

    const ogTitleMatch = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)
                      || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i);
    if (ogTitleMatch) candidateNames.push(decodeEntities(ogTitleMatch[1]));

    const titleTagMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (titleTagMatch) candidateNames.push(decodeEntities(titleTagMatch[1]));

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

    const priceBlockMatch = html.match(/(?:販売価格|価格|price)[^0-9¥￥]{0,40}(?:¥|￥)?\s*([0-9,]{2,7})\s*(?:円|税込)?/i);
    const anyPriceMatch = html.match(/(?:¥|￥)\s*([0-9,]{2,7})|([0-9,]{2,7})\s*円/);
    const rawPrice = priceBlockMatch
      ? priceBlockMatch[1]
      : (anyPriceMatch ? (anyPriceMatch[1] || anyPriceMatch[2]) : '0');
    const priceJpy = parseInt(String(rawPrice).replace(/,/g, ''), 10) || 0;

    const ogImageMatch = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)
                      || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
    const imageUrl = ogImageMatch ? resolveUrl(ogImageMatch[1], pageUrl) : '';

    return {
      name,
      priceJpy,
      imageUrl,
      options: extractOptions(html)
    };
  };

  // 分批並行抓取內頁（每批 10 個，最多抓 maxItems 個）
  async function fetchInBatches(urls, batchSize = 10) {
    const results = [];
    for (let i = 0; i < urls.length; i += batchSize) {
      const chunk = urls.slice(i, i + batchSize);
      const chunkResults = await Promise.all(
        chunk.map(async (dUrl) => {
          try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 5500);
            const resDetail = await fetch(dUrl, { headers, signal: controller.signal });
            clearTimeout(timer);
            if (!resDetail.ok) return null;
            const dHtml = await resDetail.text();
            const parsed = parseDetailHtml(dHtml, dUrl);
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
      const detailUrls = new Set();
      for (const m of html.matchAll(/href=["']([^"']*detail\.php[^"']*product_id=\d+[^"']*)["']/gi)) {
        const cleanHref = decodeEntities(m[1]);
        const idMatch = cleanHref.match(/product_id=(\d+)/);
        if (idMatch) {
          const fullUrl = new URL(cleanHref, url);
          detailUrls.add(`${fullUrl.origin}${fullUrl.pathname}?product_id=${idMatch[1]}`);
        }
      }

      const targetUrls = Array.from(detailUrls).slice(0, maxItems);
      if (targetUrls.length > 0) {
        const items = await fetchInBatches(targetUrls, 10);
        if (items.length > 0) {
          return res.status(200).json({
            items,
            meta: { foundLinks: detailUrls.length, requested: targetUrls.length, parsedItems: items.length }
          });
        }
      }
    }

    const singleItem = parseDetailHtml(html, url);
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

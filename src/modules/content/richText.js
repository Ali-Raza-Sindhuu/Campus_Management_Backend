/**
 * Post text — docs/13 §13.0 WB3. Editors write plain text with a few marks; the server turns it into HTML.
 * Every character is escaped first, so no HTML or script typed or pasted by an editor can reach the public page.
 *   ## heading · ### small heading · - list · 1. list · > quote · **bold** · *italic* · [text](https://…) · ![caption](/media/…)
 */
const escape = (text) => text.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const LINK = /^(https?:\/\/|mailto:|\/(?!\/))[^\s"'<>\\]*$/i;
const IMAGE = /^(\/(?!\/)|https:\/\/)[^\s"'<>\\]*$/i;

function inline(text) {
  return escape(text)
    .replace(/\[([^\]]+)\]\(([^()\s]+)\)/g, (match, label, url) => { const target = url.replaceAll('&amp;', '&'); return LINK.test(target) && !/&(quot|lt|gt|#39);/.test(url) ? `<a href="${url}"${/^https?:/i.test(target) ? ' target="_blank" rel="noopener noreferrer"' : ''}>${label}</a>` : label; })
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>');
}

export function toHtml(source) {
  return String(source ?? '').replaceAll('\r\n', '\n').split(/\n{2,}/).map((block) => block.trim()).filter(Boolean).map((block) => {
    const lines = block.split('\n');
    const image = /^!\[([^\]]*)\]\(([^()\s]+)\)$/.exec(block);
    if (image) return IMAGE.test(image[2]) ? `<figure><img src="${escape(image[2])}" alt="${escape(image[1])}" loading="lazy">${image[1] ? `<figcaption>${escape(image[1])}</figcaption>` : ''}</figure>` : '';
    if (lines.length === 1 && block.startsWith('### ')) return `<h3>${inline(block.slice(4))}</h3>`;
    if (lines.length === 1 && block.startsWith('## ')) return `<h2>${inline(block.slice(3))}</h2>`;
    if (lines.every((line) => /^[-•] /.test(line))) return `<ul>${lines.map((line) => `<li>${inline(line.slice(2))}</li>`).join('')}</ul>`;
    if (lines.every((line) => /^\d+[.)] /.test(line))) return `<ol>${lines.map((line) => `<li>${inline(line.replace(/^\d+[.)] /, ''))}</li>`).join('')}</ol>`;
    if (lines.every((line) => /^> ?/.test(line))) return `<blockquote><p>${lines.map((line) => inline(line.replace(/^> ?/, ''))).join('<br>')}</p></blockquote>`;
    return `<p>${lines.map(inline).join('<br>')}</p>`;
  }).join('\n');
}

/** Source text for a post written before this editor existed (simple `<p>`, `<h2>`, `<li>` markup). */
export function fromHtml(html) {
  const decode = (text) => text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&nbsp;', ' ').replaceAll('&amp;', '&');
  return decode(String(html ?? '')
    .replace(/<h2[^>]*>/gi, '\n\n## ').replace(/<h3[^>]*>/gi, '\n\n### ').replace(/<li[^>]*>/gi, '\n- ').replace(/<br\s*\/?>/gi, '\n').replace(/<\/?(p|ul|ol|h2|h3|blockquote|div)[^>]*>/gi, '\n\n')
    .replace(/<(strong|b)>(.*?)<\/\1>/gi, '**$2**').replace(/<a [^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/gi, '[$2]($1)').replace(/<[^>]+>/g, '')).replace(/\n{3,}/g, '\n\n').trim();
}

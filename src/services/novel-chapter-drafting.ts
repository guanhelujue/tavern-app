/** Remove an exact repeated boundary; never rewrite the accepted prefix. */
export function appendChapterDraft(content: string, addition: string) {
  let next = addition.trim();
  next = next.replace(/^(?:#{1,6}\s*)?第[\d一二三四五六七八九十百零〇]+章(?=\s|[:：·]|$)[^\n]*(?:\n+|$)/u, '').trim();
  if (!next) throw new Error('模型未返回新的正文，草稿已保留。');
  if (!content) return next;
  if (content.includes(next)) throw new Error('模型重复了已写正文，请调整当前情节后继续。');
  const maximum = Math.min(content.length, next.length, 2000);
  for (let size = maximum; size >= 16; size -= 1) {
    if (content.endsWith(next.slice(0, size))) { next = next.slice(size).trimStart(); break; }
  }
  if (!next.trim()) throw new Error('模型没有推进新的内容，草稿已保留。');
  return `${content}\n\n${next}`;
}

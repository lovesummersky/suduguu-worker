// Public HTML layouts represented in tickmao's Legado catalogue.
// Keep only the selectors needed by the declarative reader.
export function getFantasySources() {
  function source(name, host, sample, search, { info = '.itemtxt', title = 'h1 a', heading = '.con h1' } = {}) {
    const baseUrl = `https://${host}`;
    return {
      schemaVersion: 1, type: 'html', name, baseUrl, sampleBookUrl: baseUrl + sample,
      search: { url: baseUrl + search, links: '.itemtxt h3 a,.itemtxt h1 a' },
      book: { title: `${info} ${title}`, author: `${info} p a`, description: '.des', cover: '.item img,.book img', chapters: '#list li a' },
      chapter: { title: heading, content: '.con', exclude: 'h1', nextPage: 'a[href]' },
    };
  }
  return [
    source('得奇小说网', 'www.deqitxt.com', '/8/', '/so/so.aspx?key={{query}}'),
    source('笔趣阁 · 玄幻修仙', 'www.bqquge.org', '/121', '/so/{{query}}', { info: '.booktxt', title: 'h1' }),
    source('速读谷 · suduguu', 'www.suduguu.com', '/128/', '/i/sor.aspx?key={{query}}', { heading: '.submenu h1' }),
  ];
}

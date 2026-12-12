# Third-party notices

## Chinese classical novel catalogue

Repository: https://github.com/luoxuhai/chinese-novel

Pinned revision: `aecdc1a1b8153011f3446ebc5a0d89c3a24fc122`

The reader uses a small catalogue of four classical works and retrieves their metadata and chapter fragments from the original repository on demand. The application does not bundle full novels.

Copyright (c) 2019 Darkce

## Huaben source configuration

Repository: https://github.com/tickmao/Novel

Source configuration: `sources/legado/full.json`, Huaben entry.

The reader independently implements a restricted adapter for the public GET endpoints described by this configuration. Only chapters explicitly marked `FREE` in the current official catalogue are read. This license does not grant rights to novels published on the upstream service.

Copyright (c) 2026 Tickmao

## Jiuxiao source configuration

Repository: https://github.com/tickmao/Novel

Pinned revision: `0bed91e06818597258271229ff9748e44b1df695`

Source configuration: `sources/legado/full.json`, 九霄中文网 entry.

The reader independently implements public GET JSON endpoints for categories, search, full catalogues and chapter text. Imported JavaScript is never executed. Upstream text is retrieved on demand and is not bundled or relicensed by this repository; the configuration license does not grant rights to novels. The upstream may insert site notices or alter individual characters.

Copyright (c) 2026 Tickmao

## Linpx source provenance

Documentation: https://pixivsource.pages.dev/Linpx

Source definitions: https://raw.githubusercontent.com/DowneyRem/PixivSource/main/linpx.json

The application records the names and provenance of the two entries as unsupported configurations. It does not copy, distribute or execute their remote JavaScript/Java rules and does not assert a license for upstream novels.

## Sudugu website rules

Website: https://www.sudugu520.com/

The declarative HTML configuration was independently derived from publicly accessible pages. It is not represented as a GitHub-sourced configuration. The application retrieves requested metadata and text on demand, does not bundle novels, and does not assert a license for upstream works.

## LinkeDOM

Package: `linkedom`, used through its Worker-compatible entry point to parse HTML without executing page scripts.

ISC License

Copyright (c) 2021, Andrea Giammarchi, @WebReflection

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE
OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.

## MIT license

The following MIT license text applies to the Chinese classical novel catalogue, Huaben and Jiuxiao source configurations identified above, with their respective copyright notices.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

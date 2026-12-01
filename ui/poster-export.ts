export type PosterThemeId = 'morning' | 'warm' | 'midnight';

export interface PosterThemeSpec {
  id: PosterThemeId;
  name: string;
  tagline: string;
  bgTop: string;
  bgBottom: string;
  cardBg: string;
  cardBorder: string;
  accent: string;
  accentSoft: string;
  ink: string;
  muted: string;
  rule: string;
  quoteBg: string;
  badgeBg: string;
  badgeText: string;
}

export const POSTER_THEMES: Record<PosterThemeId, PosterThemeSpec> = {
  morning: {
    id: 'morning',
    name: '晨蓝典藏',
    tagline: '静谧蓝白 · 书卷秩序',
    bgTop: '#eef2fb',
    bgBottom: '#f9f8fc',
    cardBg: '#ffffff',
    cardBorder: '#dce3f1',
    accent: '#485ec4',
    accentSoft: '#e9eefc',
    ink: '#1f2840',
    muted: '#5e6f8c',
    rule: '#e4e8f2',
    quoteBg: '#f5f7fc',
    badgeBg: '#edf1fc',
    badgeText: '#3b51b3',
  },
  warm: {
    id: 'warm',
    name: '暖纸手札',
    tagline: '温润米纸 · 陶土印记',
    bgTop: '#f4ebdc',
    bgBottom: '#faf6ee',
    cardBg: '#fffdf8',
    cardBorder: '#e5d8c3',
    accent: '#b85d3b',
    accentSoft: '#f7e7dc',
    ink: '#2d231b',
    muted: '#736252',
    rule: '#e8dfd0',
    quoteBg: '#f8f2e7',
    badgeBg: '#f5e4d6',
    badgeText: '#9c4828',
  },
  midnight: {
    id: 'midnight',
    name: '静夜黑金',
    tagline: '曜石深蓝 · 鎏金微光',
    bgTop: '#0d1018',
    bgBottom: '#161b29',
    cardBg: '#181e2d',
    cardBorder: '#2a3348',
    accent: '#d9b56c',
    accentSoft: '#272c3f',
    ink: '#eef1f8',
    muted: '#9ca7c2',
    rule: '#293247',
    quoteBg: '#1e2537',
    badgeBg: '#2b2822',
    badgeText: '#e6c57f',
  },
};

export interface PosterSection {
  heading?: string;
  meta?: string;
  body: string;
  accent?: boolean;
}

export interface PosterPayload {
  kind: 'boardroom' | 'artifact';
  kicker: string;
  title: string;
  subtitle?: string;
  dateLabel?: string;
  badges?: string[];
  sections: PosterSection[];
  footerNote?: string;
}

const CJK_REGEX = /[\u2e80-\u9fff\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef\u3000-\u303f]/u;

export function estimateGlyphUnits(char: string): number {
  if (CJK_REGEX.test(char)) return 1.0;
  if (char === ' ') return 0.34;
  if (/[ilI1.,:;|!'`]/u.test(char)) return 0.34;
  if (/[mwMW@#%&]/u.test(char)) return 0.82;
  return 0.56;
}

/**
 * Pure CJK + Latin line wrapper that works both with Canvas measureText and
 * deterministic unit-width estimation (for tests and headless environments).
 */
export function wrapPosterLines(
  text: string,
  maxWidth: number,
  measure?: (sample: string) => number,
  fontSize = 24,
): string[] {
  const safeMax = Math.max(fontSize * 2, maxWidth);
  const measureWidth = measure ?? ((sample: string) => {
    let units = 0;
    for (const ch of sample) units += estimateGlyphUnits(ch);
    return units * fontSize;
  });

  const paragraphs = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const lines: string[] = [];

  for (const para of paragraphs) {
    if (!para.trim()) {
      lines.push('');
      continue;
    }
    let current = '';
    const tokens = tokenizeForWrap(para);
    for (const token of tokens) {
      if (!current && token === ' ') continue;
      const candidate = current + token;
      if (measureWidth(candidate) <= safeMax) {
        current = candidate;
        continue;
      }
      if (current.trimEnd()) {
        lines.push(current.trimEnd());
        current = '';
      }
      if (token === ' ') continue;
      if (measureWidth(token) <= safeMax) {
        current = token;
      } else {
        // Hard-wrap a very long Latin word / URL character by character
        let chunk = '';
        for (const ch of token) {
          if (chunk && measureWidth(chunk + ch) > safeMax) {
            lines.push(chunk);
            chunk = ch;
          } else {
            chunk += ch;
          }
        }
        current = chunk;
      }
    }
    if (current.trimEnd()) lines.push(current.trimEnd());
  }

  return lines.length ? lines : [''];
}

function tokenizeForWrap(paragraph: string): string[] {
  const tokens: string[] = [];
  let buffer = '';
  for (const ch of paragraph) {
    if (CJK_REGEX.test(ch)) {
      if (buffer) {
        tokens.push(buffer);
        buffer = '';
      }
      tokens.push(ch);
    } else if (ch === ' ' || ch === '\t') {
      if (buffer) {
        tokens.push(buffer);
        buffer = '';
      }
      tokens.push(' ');
    } else {
      buffer += ch;
    }
  }
  if (buffer) tokens.push(buffer);
  return tokens;
}

export function markdownToPosterSections(markdown: string, maxChars = 2400): PosterSection[] {
  const clipped = String(markdown ?? '').trim();
  if (!clipped) return [{body: '（空白内容）'}];
  const rawLines = clipped.replace(/\r\n?/g, '\n').split('\n');
  const sections: PosterSection[] = [];
  let currentHeading: string | undefined;
  let buffer: string[] = [];
  let totalChars = 0;
  let truncated = false;

  const flush = () => {
    const body = buffer.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    if (body || currentHeading) {
      sections.push({heading: currentHeading, body: body || ''});
    }
    currentHeading = undefined;
    buffer = [];
  };

  for (const rawLine of rawLines) {
    if (totalChars >= maxChars) {
      truncated = true;
      break;
    }
    const line = rawLine.trimEnd();
    const headingMatch = /^#{1,3}\s+(.+)$/u.exec(line);
    if (headingMatch) {
      flush();
      currentHeading = stripInlineMarkdown(headingMatch[1]);
      totalChars += currentHeading.length;
      continue;
    }
    const cleaned = stripInlineMarkdown(line.replace(/^\s*[-*+]\s+/u, '• '));
    buffer.push(cleaned);
    totalChars += cleaned.length + 1;
  }
  flush();

  if (truncated) {
    sections.push({
      meta: '节选提示',
      body: '原文较长，海报已自动收录核心摘要。完整内容保存在 Iris 本机成果库中。',
      accent: true,
    });
  }
  return sections.length ? sections : [{body: stripInlineMarkdown(clipped.slice(0, maxChars))}];
}

export function stripInlineMarkdown(line: string): string {
  return String(line ?? '')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/^>\s?/u, '「')
    .trim();
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export function renderPosterToCanvas(
  canvas: HTMLCanvasElement,
  payload: PosterPayload,
  themeId: PosterThemeId,
): {width: number; height: number} {
  const theme = POSTER_THEMES[themeId] ?? POSTER_THEMES.morning;
  const width = 960;
  const outerPad = 48;
  const cardPadX = 52;
  const cardPadY = 48;
  const cardW = width - outerPad * 2;
  const contentW = cardW - cardPadX * 2;

  const fontSans = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
  const fontSerif = '"Songti SC", "STSong", Georgia, serif';

  // Measure pass using an offscreen context
  const measureCtx = canvas.getContext('2d');
  if (!measureCtx) throw new Error('当前环境无法创建画布');

  const measureWith = (font: string) => {
    measureCtx.font = font;
    return (sample: string) => measureCtx.measureText(sample).width;
  };

  const titleFont = `600 40px ${fontSerif}`;
  const subtitleFont = `400 22px ${fontSans}`;
  const secHeadingFont = `600 24px ${fontSans}`;
  const secMetaFont = `500 18px ${fontSans}`;
  const bodyFont = `400 22px ${fontSans}`;

  const titleLines = wrapPosterLines(payload.title || 'Iris 纪要卡片', contentW, measureWith(titleFont), 40).slice(0, 3);
  const subtitleLines = payload.subtitle
    ? wrapPosterLines(payload.subtitle, contentW, measureWith(subtitleFont), 22).slice(0, 4)
    : [];

  interface MeasuredSection {
    headingLines: string[];
    meta?: string;
    bodyLines: string[];
    accent?: boolean;
    height: number;
  }

  const measuredSections: MeasuredSection[] = [];
  const maxTotalLines = 58;
  let usedLines = 0;

  for (const sec of payload.sections) {
    if (usedLines >= maxTotalLines) break;
    const innerW = sec.accent ? contentW - 44 : contentW;
    const headingLines = sec.heading
      ? wrapPosterLines(sec.heading, innerW, measureWith(secHeadingFont), 24).slice(0, 2)
      : [];
    const remaining = Math.max(2, maxTotalLines - usedLines - headingLines.length);
    let bodyLines = sec.body
      ? wrapPosterLines(sec.body, innerW, measureWith(bodyFont), 22)
      : [];
    if (bodyLines.length > remaining) {
      bodyLines = [...bodyLines.slice(0, remaining - 1), bodyLines[remaining - 1].slice(0, 24) + '…'];
    }
    usedLines += headingLines.length + bodyLines.length;

    let h = sec.accent ? 40 : 12;
    if (sec.meta) h += 26;
    if (headingLines.length) h += headingLines.length * 34 + 6;
    if (bodyLines.length) h += bodyLines.length * 34;
    if (sec.accent) h += 16;

    measuredSections.push({headingLines, meta: sec.meta, bodyLines, accent: sec.accent, height: h});
  }

  // Compute total height dynamically
  let y = outerPad + cardPadY;
  y += 38; // Kicker + Iris brand header
  y += titleLines.length * 54 + 14;
  if (subtitleLines.length) y += subtitleLines.length * 32 + 12;
  if (payload.badges?.length) y += 44;
  y += 28; // divider spacing
  for (const sec of measuredSections) {
    y += sec.height + 24;
  }
  y += 88; // footer
  const cardH = Math.max(580, y - outerPad);
  const height = Math.min(2600, cardH + outerPad * 2);

  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('画布初始化失败');

  // Background gradient
  const grad = ctx.createLinearGradient(0, 0, width, height);
  grad.addColorStop(0, theme.bgTop);
  grad.addColorStop(1, theme.bgBottom);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // Subtle decorative glow
  ctx.save();
  const radial = ctx.createRadialGradient(width - 120, 120, 20, width - 120, 120, 340);
  radial.addColorStop(0, theme.accent + '22');
  radial.addColorStop(1, theme.accent + '00');
  ctx.fillStyle = radial;
  ctx.fillRect(0, 0, width, height);
  ctx.restore();

  // Main editorial card
  ctx.save();
  ctx.shadowColor = themeId === 'midnight' ? 'rgba(0,0,0,0.45)' : 'rgba(28,39,66,0.10)';
  ctx.shadowBlur = 36;
  ctx.shadowOffsetY = 14;
  drawRoundedRect(ctx, outerPad, outerPad, cardW, height - outerPad * 2, 26);
  ctx.fillStyle = theme.cardBg;
  ctx.fill();
  ctx.restore();

  drawRoundedRect(ctx, outerPad, outerPad, cardW, height - outerPad * 2, 26);
  ctx.strokeStyle = theme.cardBorder;
  ctx.lineWidth = 2;
  ctx.stroke();

  // Top accent ribbon inside card
  ctx.save();
  drawRoundedRect(ctx, outerPad, outerPad, cardW, height - outerPad * 2, 26);
  ctx.clip();
  ctx.fillStyle = theme.accent;
  ctx.fillRect(outerPad, outerPad, cardW, 7);
  ctx.restore();

  let cursorY = outerPad + cardPadY + 6;
  const leftX = outerPad + cardPadX;

  // Kicker + date row
  ctx.font = `600 17px ${fontSans}`;
  ctx.fillStyle = theme.accent;
  ctx.textBaseline = 'top';
  ctx.fillText(payload.kicker.toUpperCase(), leftX, cursorY);

  const dateText = payload.dateLabel ?? new Date().toLocaleDateString('zh-CN', {year: 'numeric', month: '2-digit', day: '2-digit'});
  ctx.font = `500 17px ${fontSans}`;
  ctx.fillStyle = theme.muted;
  const dateWidth = ctx.measureText(dateText).width;
  ctx.fillText(dateText, leftX + contentW - dateWidth, cursorY);
  cursorY += 36;

  // Title
  ctx.font = titleFont;
  ctx.fillStyle = theme.ink;
  for (const line of titleLines) {
    ctx.fillText(line, leftX, cursorY);
    cursorY += 54;
  }
  cursorY += 8;

  // Subtitle
  if (subtitleLines.length) {
    ctx.font = subtitleFont;
    ctx.fillStyle = theme.muted;
    for (const line of subtitleLines) {
      ctx.fillText(line, leftX, cursorY);
      cursorY += 32;
    }
    cursorY += 10;
  }

  // Badges
  if (payload.badges?.length) {
    let bx = leftX;
    ctx.font = `500 16px ${fontSans}`;
    for (const badge of payload.badges.slice(0, 5)) {
      const tw = ctx.measureText(badge).width;
      const bw = tw + 24;
      if (bx + bw > leftX + contentW) break;
      drawRoundedRect(ctx, bx, cursorY, bw, 32, 16);
      ctx.fillStyle = theme.badgeBg;
      ctx.fill();
      ctx.fillStyle = theme.badgeText;
      ctx.fillText(badge, bx + 12, cursorY + 7);
      bx += bw + 10;
    }
    cursorY += 44;
  }

  // Divider
  ctx.strokeStyle = theme.rule;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(leftX, cursorY + 6);
  ctx.lineTo(leftX + contentW, cursorY + 6);
  ctx.stroke();
  cursorY += 28;

  // Sections
  const footerReserve = outerPad + cardPadY + 64;
  for (const sec of measuredSections) {
    if (cursorY + sec.height > height - footerReserve) break;
    const textX = sec.accent ? leftX + 24 : leftX;
    if (sec.accent) {
      drawRoundedRect(ctx, leftX, cursorY, contentW, sec.height, 14);
      ctx.fillStyle = theme.quoteBg;
      ctx.fill();
      ctx.fillStyle = theme.accent;
      drawRoundedRect(ctx, leftX, cursorY, 5, sec.height, 3);
      ctx.fill();
      cursorY += 20;
    }
    if (sec.meta) {
      ctx.font = secMetaFont;
      ctx.fillStyle = theme.accent;
      ctx.fillText(sec.meta, textX, cursorY);
      cursorY += 26;
    }
    if (sec.headingLines.length) {
      ctx.font = secHeadingFont;
      ctx.fillStyle = theme.ink;
      for (const hLine of sec.headingLines) {
        ctx.fillText(hLine, textX, cursorY);
        cursorY += 34;
      }
      cursorY += 6;
    }
    if (sec.bodyLines.length) {
      ctx.font = bodyFont;
      ctx.fillStyle = sec.accent ? theme.ink : theme.ink;
      for (const bLine of sec.bodyLines) {
        if (bLine) ctx.fillText(bLine, textX, cursorY);
        cursorY += 34;
      }
    }
    cursorY += sec.accent ? 36 : 24;
  }

  // Footer bar
  const footerY = height - outerPad - 64;
  ctx.strokeStyle = theme.rule;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(leftX, footerY);
  ctx.lineTo(leftX + contentW, footerY);
  ctx.stroke();

  ctx.font = `italic 600 24px ${fontSerif}`;
  ctx.fillStyle = theme.accent;
  ctx.fillText('Iris', leftX, footerY + 18);

  ctx.font = `400 16px ${fontSans}`;
  ctx.fillStyle = theme.muted;
  const note = payload.footerNote ?? '本机生成 · 零云端上传 · 私密人生智囊团';
  const noteW = ctx.measureText(note).width;
  ctx.fillText(note, leftX + contentW - noteW, footerY + 23);

  return {width, height};
}

export async function exportPosterPng(
  canvas: HTMLCanvasElement,
  filename: string,
): Promise<{saved?: boolean; cancelled?: boolean; filename?: string}> {
  const safeName = (filename || 'iris-card').replace(/\.png$/i, '') + '.png';
  const dataUrl = canvas.toDataURL('image/png');
  const base64 = dataUrl.replace(/^data:image\/png;base64,/, '');

  const irisBridge = typeof window !== 'undefined' ? (window as unknown as {iris?: {invoke?: (kind: string, payload?: unknown) => Promise<{ok: boolean; result?: {saved?: boolean; cancelled?: boolean; filename?: string}; error?: {message: string; code?: string}}>}}).iris : undefined;
  if (typeof irisBridge?.invoke === 'function') {
    const response = await irisBridge.invoke('poster.save', {
      filename: safeName,
      base64,
    });
    if (!response.ok) {
      throw Object.assign(new Error(response.error?.message ?? '保存海报失败'), {code: response.error?.code});
    }
    return response.result ?? {saved: true, filename: safeName};
  }

  const link = document.createElement('a');
  link.href = dataUrl;
  link.download = safeName;
  link.click();
  return {saved: true, filename: safeName};
}

export async function copyPosterToClipboard(canvas: HTMLCanvasElement): Promise<void> {
  if (!navigator.clipboard || typeof ClipboardItem === 'undefined') {
    throw new Error('当前系统环境不支持直接复制图片，请点击「保存 PNG」');
  }
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(b => (b ? resolve(b) : reject(new Error('无法生成图片数据'))), 'image/png');
  });
  await navigator.clipboard.write([new ClipboardItem({'image/png': blob})]);
}

import type { EmailBlock, EmailGlobalTheme } from './email-builder-types';
import { DEFAULT_EMAIL_THEME } from './email-builder-types.ts';
import { convertHtmlToPlainText } from './email-builder-sync.ts';
import { escapeAttr, safeImageUrl, safeLinkUrl } from './safe-url.ts';

/** A link for href="…". Unsafe, empty or unfinished ("https://") addresses become "#". */
const link = (url: unknown) => escapeAttr(safeLinkUrl(url)).replace(/^https?:\/\/$/i, '') || '#';
const image = (url: unknown) => escapeAttr(safeImageUrl(url));
/** Text between tags. Tags someone typed on purpose stay; a lone "<" cannot break the email. */
const txt = (v: unknown) => String(v ?? '').replace(/<(?![a-z!/])/gi, '&lt;');
/** A CSS value for style="…". */
const css = (v: unknown) => String(v ?? '').replace(/["<>;{}]/g, '');
/** The author's value, even when emptied on purpose; the default only when it was never set. */
const or = (v: unknown, fallback: string) => (v === undefined || v === null ? fallback : String(v));
/** Typed line breaks become <br />, but not between the tags of pasted markup. */
const lines = (v: unknown) => (/<(?:table|div|p|ul|ol|h[1-6]|br)\b/i.test(String(v ?? '')) ? txt(v) : txt(v).replace(/\n/g, '<br />'));

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
/** Emails cannot run a clock, so the timer shows when the offer ends. Empty without a deadline. */
export function countdownParts(deadline: unknown): Array<{ value: string; label: string }> {
  const m = /^\d{4}-(\d{2})-(\d{2})T(\d{2}:\d{2})/.exec(String(deadline ?? ''));
  if (!m || !MONTHS[Number(m[1]) - 1]) return [];
  return [
    { value: String(Number(m[2])), label: 'DAY' },
    { value: MONTHS[Number(m[1]) - 1], label: 'MONTH' },
    { value: m[3], label: 'TIME' },
  ];
}

/** Colours of a button block: the button, its text, and the band behind it (older blocks kept the button colour in bg_color). */
export function buttonColors(styles: EmailBlock['styles'], theme: EmailGlobalTheme) {
  const button = styles?.button_bg || styles?.bg_color || theme.primary_color;
  const band = styles?.button_bg && styles.bg_color && styles.bg_color !== styles.button_bg ? styles.bg_color : '';
  return { button, band, text: styles?.button_color || styles?.text_color || '#ffffff' };
}

export function renderBlockHtml(block: EmailBlock, theme: EmailGlobalTheme): string {
  const { type, content } = block;
  const styles = Object.fromEntries(
    Object.entries(block.styles ?? {}).map(([k, v]) => [k, typeof v === 'string' ? css(v) : v]),
  ) as NonNullable<EmailBlock['styles']>;
  const padT = styles.padding_top ?? 16;
  const padB = styles.padding_bottom ?? 16;
  const padL = styles.padding_left ?? 24;
  const padR = styles.padding_right ?? 24;
  const bandColor = type === 'button' ? buttonColors(styles, theme).band : styles.bg_color;
  const bg = bandColor ? `background-color:${bandColor};` : '';
  const border =
    type !== 'divider' && styles.border_style && styles.border_style !== 'none' && styles.border_width
      ? `border:${styles.border_width}px ${styles.border_style} ${styles.border_color || 'transparent'};`
      : '';
  const align = styles.alignment ?? (type === 'button' || type === 'image' ? 'center' : 'left');
  const textColor = styles.text_color ?? theme.text_color;

  const highlight = styles.highlight_color && styles.highlight_color !== 'transparent' ? `background-color:${styles.highlight_color};` : '';
  const containerStyle = `padding:${padT}px ${padR}px ${padB}px ${padL}px;${bg}${border}text-align:${align};`;

  switch (type) {
    case 'header': {
      const logoUrl = content.logo_url || '';
      const title = content.title || 'Brand Logo';
      const navLinks = Array.isArray(content.nav_links) ? content.nav_links : [];
      return `
        <tr>
          <td style="${containerStyle}">
            <table width="100%" border="0" cellpadding="0" cellspacing="0">
              <tr>
                <td align="left" style="vertical-align:middle;">
                  ${
                    logoUrl
                      ? `<img src="${image(logoUrl)}" alt="${escapeAttr(title)}" height="36" style="max-height:36px;border:0;display:block;" />`
                      : `<span style="font-size:20px;font-weight:bold;color:${theme.heading_color};letter-spacing:-0.5px;">${txt(title)}</span>`
                  }
                </td>
                ${
                  navLinks.length > 0
                    ? `<td align="right" style="vertical-align:middle;">
                        ${navLinks
                          .map(
                            (l: any) =>
                              `<a href="${link(l.url)}" style="color:${textColor};text-decoration:none;font-size:13px;font-weight:600;margin-left:16px;">${txt(l.label || 'Link')}</a>`,
                          )
                          .join('')}
                      </td>`
                    : ''
                }
              </tr>
            </table>
          </td>
        </tr>`;
    }

    case 'hero': {
      const eyebrow = content.eyebrow ? `<p style="font-size:12px;font-weight:bold;text-transform:uppercase;letter-spacing:1px;color:${theme.primary_color};margin:0 0 8px 0;">${txt(content.eyebrow)}</p>` : '';
      const title = content.title ? `<h1 style="font-size:28px;font-weight:800;color:${styles.text_color || theme.heading_color};margin:0 0 12px 0;line-height:1.2;">${lines(content.title)}</h1>` : '';
      const body = content.body ? `<p style="font-size:15px;color:${textColor};line-height:1.6;margin:0 0 20px 0;">${lines(content.body)}</p>` : '';
      const btnText = content.button_text;
      const btnUrl = content.button_url || '#';
      const btnBg = css(content.button_bg) || theme.primary_color;
      const btnColor = css(content.button_color) || '#ffffff';
      const button = btnText
        ? `<table border="0" cellpadding="0" cellspacing="0" style="margin:${align === 'center' ? '0 auto' : align === 'right' ? '0 0 0 auto' : '0'};">
            <tr>
              <td align="center" style="border-radius:8px;background-color:${btnBg};">
                <a href="${link(btnUrl)}" target="_blank" style="font-size:14px;font-weight:bold;color:${btnColor};text-decoration:none;padding:12px 28px;display:inline-block;border-radius:8px;">${txt(btnText)}</a>
              </td>
            </tr>
          </table>`
        : '';

      return `
        <tr>
          <td style="${containerStyle}">
            ${eyebrow}
            ${title}
            ${body}
            ${button}
          </td>
        </tr>`;
    }

    case 'title': {
      const headingLevel = /^h[1-6]$/.test(content.heading_level) ? content.heading_level : 'h1';
      const rawText = content.text ?? content.title ?? 'Headline Title';
      const defaultSize = headingLevel === 'h1' ? 28 : headingLevel === 'h2' ? 24 : headingLevel === 'h3' ? 20 : 16;
      const fontSize = styles.font_size || defaultSize;
      const fontFamily = styles.font_family || theme.font_family;
      const fontWeight = styles.font_weight || '800';
      const color = styles.text_color || theme.heading_color;
      const textAlign = styles.alignment || align || 'left';
      const lineHeight = styles.line_height || 1.2;
      const letterSpacing = styles.letter_spacing !== undefined ? `letter-spacing:${styles.letter_spacing}px;` : 'letter-spacing:-0.5px;';
      const formattedHtml = lines(rawText);

      const textStyle = `font-family:${fontFamily};font-size:${fontSize}px;font-weight:${fontWeight};color:${color};text-align:${textAlign};line-height:${lineHeight};${letterSpacing}font-style:${styles.font_style || 'normal'};text-decoration:${styles.text_decoration || 'none'};${highlight}margin:0;`;

      return `
        <tr>
          <td style="${containerStyle}">
            <${headingLevel} style="${textStyle}">${formattedHtml}</${headingLevel}>
          </td>
        </tr>`;
    }

    case 'paragraph': {
      const rawText = content.text ?? content.body ?? 'Paragraph copy goes here.';
      const fontSize = styles.font_size || 15;
      const fontFamily = styles.font_family || theme.font_family;
      const fontWeight = styles.font_weight || 'normal';
      const fontStyle = styles.font_style || 'normal';
      const textDecoration = styles.text_decoration || 'none';
      const color = styles.text_color || textColor;
      const textAlign = styles.alignment || align || 'left';
      const lineHeight = styles.line_height || 1.6;
      const letterSpacing = styles.letter_spacing ? `letter-spacing:${styles.letter_spacing}px;` : '';
      const formattedHtml = lines(rawText);

      const textStyle = `font-family:${fontFamily};font-size:${fontSize}px;font-weight:${fontWeight};font-style:${fontStyle};text-decoration:${textDecoration};color:${color};text-align:${textAlign};line-height:${lineHeight};${letterSpacing}${highlight}margin:0;`;

      return `
        <tr>
          <td style="${containerStyle}">
            <div style="${textStyle}">${formattedHtml}</div>
          </td>
        </tr>`;
    }

    case 'list': {
      const listType = content.list_type || 'bullet';
      const items: string[] = Array.isArray(content.items) ? content.items : ['Item 1', 'Item 2', 'Item 3'];
      const fontSize = styles.font_size || 14;
      const color = styles.text_color || textColor;
      const lineHeight = styles.line_height || 1.6;
      const Tag = listType === 'numbered' ? 'ol' : 'ul';

      return `
        <tr>
          <td style="${containerStyle}">
            <${Tag} style="margin:0;padding-left:24px;font-family:${theme.font_family};font-size:${fontSize}px;color:${color};line-height:${lineHeight};">
              ${items.map(it => `<li style="margin-bottom:8px;">${txt(it)}</li>`).join('')}
            </${Tag}>
          </td>
        </tr>`;
    }

    case 'table': {
      const headers: string[] = Array.isArray(content.headers) ? content.headers : ['Item', 'Qty', 'Price'];
      const rows: string[][] = Array.isArray(content.rows) ? content.rows : [];
      const borderColor = styles.border_color || '#e2e8f0';

      return `
        <tr>
          <td style="${containerStyle}">
            <table width="100%" border="0" cellpadding="8" cellspacing="0" style="border-collapse:collapse;border:1px solid ${borderColor};font-family:${theme.font_family};font-size:13px;">
              <tr style="background:#f8fafc;font-weight:bold;color:${theme.heading_color};border-bottom:1px solid ${borderColor};">
                ${headers.map(h => `<td style="padding:10px 12px;border-right:1px solid ${borderColor};">${txt(h)}</td>`).join('')}
              </tr>
              ${rows.map(row => `
                <tr style="border-bottom:1px solid ${borderColor};color:${textColor};">
                  ${row.map(cell => `<td style="padding:8px 12px;border-right:1px solid ${borderColor};">${txt(cell)}</td>`).join('')}
                </tr>
              `).join('')}
            </table>
          </td>
        </tr>`;
    }

    case 'video': {
      const videoUrl = content.video_url || '';
      const thumbUrl = content.thumbnail_url || 'https://images.unsplash.com/photo-1536240478700-b869070f9279?w=800&auto=format&fit=crop&q=80';
      const title = content.title || 'Watch Video';

      return `
        <tr>
          <td style="${containerStyle}">
            <table width="100%" border="0" cellpadding="0" cellspacing="0" style="max-width:540px;margin:0 auto;border-radius:12px;overflow:hidden;background:#000000;text-align:center;">
              <tr>
                <td style="position:relative;">
                  <a href="${link(videoUrl)}" target="_blank" style="text-decoration:none;display:block;">
                    <img src="${image(thumbUrl)}" alt="${escapeAttr(title)}" style="width:100%;height:auto;display:block;opacity:0.85;" />
                    <div style="padding:12px;background:#0f172a;color:#ffffff;font-size:12px;font-weight:bold;font-family:${theme.font_family};">
                      ▶ ${txt(title)}
                    </div>
                  </a>
                </td>
              </tr>
            </table>
          </td>
        </tr>`;
    }

    case 'icons': {
      const items: Array<{ icon: string; label: string }> = Array.isArray(content.items) ? content.items : [
        { icon: '⭐', label: 'Top Rated' },
        { icon: '🚀', label: 'Fast Delivery' },
        { icon: '🛡️', label: '100% Secure' },
      ];
      return `
        <tr>
          <td style="${containerStyle}">
            <table width="100%" border="0" cellpadding="0" cellspacing="0">
              <tr>
                ${items.map(it => `
                  <td align="center" style="vertical-align:top;padding:8px;">
                    <div style="font-size:24px;margin-bottom:4px;">${txt(it.icon)}</div>
                    <div style="font-size:12px;font-weight:bold;color:${theme.heading_color};font-family:${theme.font_family};">${txt(it.label)}</div>
                  </td>
                `).join('')}
              </tr>
            </table>
          </td>
        </tr>`;
    }

    case 'text': {
      const rawText = content.text ?? content.body ?? content.heading ?? content.title ?? '';
      const fontSize = styles.font_size || 16;
      const fontFamily = styles.font_family || theme.font_family;
      const fontWeight = styles.font_weight || 'normal';
      const fontStyle = styles.font_style || 'normal';
      const textDecoration = styles.text_decoration || 'none';
      const color = styles.text_color || textColor;
      const textAlign = styles.alignment || align || 'left';
      const lineHeight = styles.line_height || 1.4;
      const letterSpacing = styles.letter_spacing ? `letter-spacing:${styles.letter_spacing}px;` : '';

      // Format newlines into HTML breaks
      const formattedHtml = lines(rawText);

      const textStyle = `font-family:${fontFamily};font-size:${fontSize}px;font-weight:${fontWeight};font-style:${fontStyle};text-decoration:${textDecoration};color:${color};text-align:${textAlign};line-height:${lineHeight};${letterSpacing}${highlight}margin:0;`;

      return `
        <tr>
          <td style="${containerStyle}">
            <div style="${textStyle}">${formattedHtml}</div>
          </td>
        </tr>`;
    }

    case 'button': {
      const btnText = content.label || content.text || 'Click Here';
      const btnUrl = content.url || '#';
      const { button: btnBg, text: btnColor } = buttonColors(styles, theme);
      const radius = styles.border_radius ?? 8;
      return `
        <tr>
          <td style="${containerStyle}">
            <table border="0" cellpadding="0" cellspacing="0"${styles.full_width ? ' width="100%"' : ''} style="margin:${align === 'center' ? '0 auto' : align === 'right' ? '0 0 0 auto' : '0'};">
              <tr>
                <td align="center" style="border-radius:${radius}px;background-color:${btnBg};">
                  <a href="${link(btnUrl)}" target="_blank" style="font-size:14px;font-weight:bold;color:${btnColor};text-decoration:none;padding:12px 28px;display:${styles.full_width ? 'block' : 'inline-block'};border-radius:${radius}px;">${txt(btnText)}</a>
                </td>
              </tr>
            </table>
          </td>
        </tr>`;
    }

    case 'image': {
      const imgUrl = content.src || content.url || 'https://images.unsplash.com/photo-1579546929518-9e396f3cc809?w=600&auto=format&fit=crop&q=80';
      const alt = content.alt || '';
      const linkUrl = link(content.link_url) === '#' ? '' : content.link_url;
      const width = styles.image_width ?? 100;
      const radius = styles.border_radius ?? 8;
      const imgTag = `<img src="${image(imgUrl)}" alt="${escapeAttr(alt)}" style="${width < 100 ? `width:${width}%;` : ''}max-width:100%;height:auto;border:0;display:block;border-radius:${radius}px;margin:${align === 'center' ? '0 auto' : align === 'right' ? '0 0 0 auto' : '0'};" />`;
      const linkedImg = linkUrl ? `<a href="${link(linkUrl)}" target="_blank">${imgTag}</a>` : imgTag;

      // Optional CTA button overlaid on the image (9-position grid).
      if (content.cta_enabled && content.cta_text) {
        const pos: string = content.cta_position || 'center-center';
        const [vPos, hPos] = pos.split('-');
        const vAlign = vPos === 'top' ? 'top' : vPos === 'bottom' ? 'bottom' : 'middle';
        const hAlign = hPos === 'left' ? 'left' : hPos === 'right' ? 'right' : 'center';
        const ctaBg = css(content.cta_bg) || theme.primary_color || '#7c3aed';
        const ctaColor = css(content.cta_color) || '#ffffff';
        const ctaHref = content.cta_url || linkUrl || '#';
        const ctaBtn = `<a href="${link(ctaHref)}" target="_blank" style="display:inline-block;background:${ctaBg};color:${ctaColor};font-size:13px;font-weight:bold;text-decoration:none;padding:10px 22px;border-radius:8px;box-shadow:0 4px 14px rgba(0,0,0,0.25);">${txt(content.cta_text)}</a>`;
        return `
        <tr>
          <td style="${containerStyle}">
            <!--[if mso]>${linkedImg}<div style="text-align:${hAlign};margin-top:8px;">${ctaBtn}</div><![endif]-->
            <!--[if !mso]><!-->
            <div style="position:relative;display:inline-block;max-width:100%;width:100%;text-align:${hAlign};">
              ${linkedImg}
              <div style="position:absolute;${vAlign === 'top' ? 'top:14px;' : vAlign === 'bottom' ? 'bottom:14px;' : 'top:50%;transform:translateY(-50%);'}left:14px;right:14px;text-align:${hAlign};">
                ${ctaBtn}
              </div>
            </div>
            <!--<![endif]-->
          </td>
        </tr>`;
      }

      return `
        <tr>
          <td style="${containerStyle}">
            ${linkedImg}
          </td>
        </tr>`;
    }

    case 'columns_2': {
      const col1 = content.col1 || { title: 'Feature 1', body: 'Description for column 1', button_text: 'Learn More' };
      const col2 = content.col2 || { title: 'Feature 2', body: 'Description for column 2', button_text: 'Learn More' };
      return `
        <tr>
          <td style="${containerStyle}">
            <table width="100%" border="0" cellpadding="0" cellspacing="0">
              <tr>
                <td width="48%" class="stack-column" style="vertical-align:top;background-color:#f8fafc;border-radius:12px;padding:16px;">
                  ${col1.image_url ? `<img src="${image(col1.image_url)}" alt="" style="width:100%;height:auto;border-radius:8px;margin-bottom:12px;display:block;" />` : ''}
                  <h3 style="font-size:16px;font-weight:bold;color:${theme.heading_color};margin:0 0 6px 0;">${txt(col1.title)}</h3>
                  <p style="font-size:13px;color:${textColor};line-height:1.5;margin:0 0 12px 0;">${lines(col1.body)}</p>
                  ${col1.button_text ? `<a href="${link(col1.button_url)}" style="font-size:12px;font-weight:bold;color:${theme.primary_color};text-decoration:none;">${txt(col1.button_text)} →</a>` : ''}
                </td>
                <td width="4%" class="stack-spacer"></td>
                <td width="48%" class="stack-column" style="vertical-align:top;background-color:#f8fafc;border-radius:12px;padding:16px;">
                  ${col2.image_url ? `<img src="${image(col2.image_url)}" alt="" style="width:100%;height:auto;border-radius:8px;margin-bottom:12px;display:block;" />` : ''}
                  <h3 style="font-size:16px;font-weight:bold;color:${theme.heading_color};margin:0 0 6px 0;">${txt(col2.title)}</h3>
                  <p style="font-size:13px;color:${textColor};line-height:1.5;margin:0 0 12px 0;">${lines(col2.body)}</p>
                  ${col2.button_text ? `<a href="${link(col2.button_url)}" style="font-size:12px;font-weight:bold;color:${theme.primary_color};text-decoration:none;">${txt(col2.button_text)} →</a>` : ''}
                </td>
              </tr>
            </table>
          </td>
        </tr>`;
    }

    case 'columns_3': {
      const items = Array.isArray(content.items) ? content.items : [
        { icon: '🚀', title: 'Fast Delivery', body: 'Same-day instant dispatch' },
        { icon: '🛡️', title: 'Secure Checkouts', body: 'Bank-grade SSL security' },
        { icon: '⭐', title: '5-Star Support', body: '24/7 priority customer care' },
      ];
      return `
        <tr>
          <td style="${containerStyle}">
            <table width="100%" border="0" cellpadding="0" cellspacing="0">
              <tr>
                ${items
                  .map(
                    (it: any) => `
                  <td width="31%" class="stack-column" style="vertical-align:top;text-align:center;padding:12px;background:#f8fafc;border-radius:12px;">
                    <div style="font-size:24px;margin-bottom:8px;">${txt(it.icon || '✨')}</div>
                    <h4 style="font-size:14px;font-weight:bold;color:${theme.heading_color};margin:0 0 4px 0;">${txt(it.title)}</h4>
                    <p style="font-size:12px;color:${textColor};margin:0;line-height:1.4;">${txt(it.body)}</p>
                  </td>
                  <td width="3.5%" class="stack-spacer"></td>
                `,
                  )
                  .join('')}
              </tr>
            </table>
          </td>
        </tr>`;
    }

    case 'product_card': {
      const title = or(content.title, 'Product name');
      const desc = or(content.description, '');
      const price = or(content.price, '');
      const originalPrice = or(content.original_price, '');
      const badge = or(content.badge, '');
      const imgUrl = content.image_url || 'https://images.unsplash.com/photo-1526170375885-4d8ecf77b99f?w=400&auto=format&fit=crop&q=80';
      const btnText = or(content.button_text, 'View product');
      const btnUrl = content.button_url || '#';

      return `
        <tr>
          <td style="${containerStyle}">
            <table width="100%" border="0" cellpadding="0" cellspacing="0" style="border:1px solid #e2e8f0;border-radius:16px;overflow:hidden;background:#ffffff;">
              <tr>
                <td width="40%" class="stack-column" style="vertical-align:middle;padding:0;">
                  <img src="${image(imgUrl)}" alt="${escapeAttr(title)}" style="width:100%;height:100%;object-fit:cover;display:block;" />
                </td>
                <td width="60%" class="stack-column" style="vertical-align:middle;padding:20px;">
                  ${badge ? `<span style="background:${theme.primary_color}15;color:${theme.primary_color};font-size:10px;font-weight:bold;padding:3px 8px;border-radius:4px;letter-spacing:0.5px;">${txt(badge)}</span>` : ''}
                  <h3 style="font-size:16px;font-weight:bold;color:${theme.heading_color};margin:8px 0 4px 0;">${txt(title)}</h3>
                  <p style="font-size:12px;color:${textColor};line-height:1.4;margin:0 0 12px 0;">${lines(desc)}</p>
                  <div style="margin-bottom:14px;">
                    <span style="font-size:20px;font-weight:800;color:${theme.heading_color};">${txt(price)}</span>
                    ${originalPrice ? `<span style="font-size:13px;color:#94a3b8;text-decoration:line-through;margin-left:6px;">${txt(originalPrice)}</span>` : ''}
                  </div>
                  ${btnText ? `<a href="${link(btnUrl)}" style="background:${theme.primary_color};color:#ffffff;font-size:12px;font-weight:bold;text-decoration:none;padding:8px 18px;border-radius:6px;display:inline-block;">${txt(btnText)}</a>` : ''}
                </td>
              </tr>
            </table>
          </td>
        </tr>`;
    }

    case 'coupon': {
      const code = or(content.code, '{{discount_code}}');
      const discount = or(content.discount_label, '');
      const expiry = or(content.expiry_text, '');
      return `
        <tr>
          <td style="${containerStyle}">
            <table width="100%" border="0" cellpadding="0" cellspacing="0" style="border:2px dashed ${theme.primary_color};border-radius:16px;background:#f5f3ff;padding:20px;text-align:center;">
              <tr>
                <td>
                  <p style="font-size:12px;font-weight:bold;color:${theme.primary_color};text-transform:uppercase;letter-spacing:1px;margin:0 0 4px 0;">Exclusive Voucher</p>
                  <h2 style="font-size:26px;font-weight:800;color:#312e81;margin:0 0 10px 0;">${txt(discount)}</h2>
                  <div style="background:#ffffff;border:1px solid #c7d2fe;display:inline-block;padding:8px 24px;border-radius:8px;font-family:monospace;font-size:18px;font-weight:bold;color:${theme.primary_color};letter-spacing:2px;margin-bottom:8px;">
                    ${txt(code)}
                  </div>
                  <p style="font-size:11px;color:#6b7280;margin:0;">${txt(expiry)}</p>
                </td>
              </tr>
            </table>
          </td>
        </tr>`;
    }

    case 'countdown': {
      const parts = countdownParts(content.deadline);
      const label = or(content.label, 'OFFER ENDS');
      const subtext = or(content.subtext, '');
      return `
        <tr>
          <td style="${containerStyle}">
            <table width="100%" border="0" cellpadding="0" cellspacing="0" style="background:#0f172a;border-radius:16px;padding:24px;text-align:center;color:#ffffff;">
              <tr>
                <td>
                  <p style="font-size:12px;font-weight:bold;color:#38bdf8;letter-spacing:1px;margin:0 0 12px 0;">${txt(label)}</p>
                  ${parts.length ? `<table border="0" cellpadding="0" cellspacing="0" style="margin:0 auto 12px auto;">
                    <tr>
                      ${parts.map((p) => `<td style="background:#1e293b;border-radius:8px;padding:8px 12px;font-size:22px;font-weight:bold;color:#ffffff;min-width:44px;text-align:center;">${p.value}<div style="font-size:9px;color:#94a3b8;font-weight:normal;">${p.label}</div></td>`).join('<td style="padding:0 4px;font-size:1px;">&nbsp;</td>')}
                    </tr>
                  </table>` : ''}
                  <p style="font-size:11px;color:#94a3b8;margin:0;">${txt(subtext)}</p>
                </td>
              </tr>
            </table>
          </td>
        </tr>`;
    }

    case 'testimonial': {
      const quote = or(content.quote, '');
      const author = or(content.author, '');
      const role = or(content.role, '');
      return `
        <tr>
          <td style="${containerStyle}">
            <table width="100%" border="0" cellpadding="0" cellspacing="0" style="background:#f8fafc;border-left:4px solid ${theme.primary_color};border-radius:0 12px 12px 0;padding:18px;">
              <tr>
                <td>
                  <div style="font-size:14px;color:#f59e0b;margin-bottom:6px;">★★★★★</div>
                  <p style="font-size:14px;font-style:italic;color:${textColor};line-height:1.5;margin:0 0 10px 0;">${lines(quote)}</p>
                  <p style="font-size:12px;font-weight:bold;color:${theme.heading_color};margin:0;">${txt(author)}${role ? ` <span style="font-weight:normal;color:#64748b;">· ${txt(role)}</span>` : ''}</p>
                </td>
              </tr>
            </table>
          </td>
        </tr>`;
    }

    case 'divider': {
      const color = styles.border_color || styles.text_color || '#e2e8f0';
      return `
        <tr>
          <td style="${containerStyle}">
            <hr style="border:0;border-top:${styles.border_width || 1}px ${styles.border_style || 'solid'} ${color};margin:0;" />
          </td>
        </tr>`;
    }

    case 'spacer': {
      const height = Number(content.height) || 24;
      return `<tr><td height="${height}" style="height:${height}px;line-height:${height}px;font-size:1px;">&nbsp;</td></tr>`;
    }

    case 'social': {
      const links = Array.isArray(content.links) ? content.links : [
        { platform: 'Twitter / X', url: 'https://twitter.com' },
        { platform: 'LinkedIn', url: 'https://linkedin.com' },
        { platform: 'Instagram', url: 'https://instagram.com' },
        { platform: 'GitHub', url: 'https://github.com' },
      ];
      return `
        <tr>
          <td style="${containerStyle}">
            <table border="0" cellpadding="0" cellspacing="0" style="margin:0 auto;">
              <tr>
                ${links
                  .map(
                    (l: any) => `
                  <td style="padding:0 8px;">
                    <a href="${link(l.url)}" target="_blank" style="font-size:12px;font-weight:600;color:${theme.primary_color};text-decoration:none;">${txt(l.platform || 'Link')}</a>
                  </td>
                `,
                  )
                  .join('')}
              </tr>
            </table>
          </td>
        </tr>`;
    }

    case 'footer': {
      const company = or(content.company, '');
      const address = or(content.address, '');
      const unsubUrl = content.unsubscribe_url || '{{unsubscribe_url}}';
      return `
        <tr>
          <td style="${containerStyle}color:#64748b;font-size:11px;line-height:1.5;">
            <p style="margin:0 0 6px 0;">© ${new Date().getFullYear()} ${txt(company)}${company ? '.' : ''} All rights reserved.</p>
            <p style="margin:0 0 10px 0;">${txt(address)}</p>
            <p style="margin:0;">
              You received this email because you signed up with ${company ? txt(company) : 'us'}.
              <a href="${link(unsubUrl)}" style="color:#64748b;text-decoration:underline;margin-left:4px;">Unsubscribe</a> · 
              <a href="{{preferences_url}}" style="color:#64748b;text-decoration:underline;margin-left:4px;">Manage Preferences</a>
            </p>
          </td>
        </tr>`;
    }

    case 'fashion_hero': {
      const brandLogo = content.brand_logo || 'logo-ipsum';
      const navLinks = Array.isArray(content.nav_links) ? content.nav_links : ['Marketplace', 'How it works', 'Creators', 'FAQ'];
      const headline = content.headline || 'Pick only two — we dare you';
      const bgGradient = styles.gradient_bg || 'linear-gradient(180deg, #dbeafe 0%, #fed7aa 50%, #f43f5e 100%)';
      const heroImage = content.hero_image || 'https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?w=800&auto=format&fit=crop&q=80';

      return `
        <tr>
          <td style="padding:${padT}px ${padR}px ${padB}px ${padL}px;">
            <div style="background:${bgGradient};border-radius:24px;padding:36px 28px;text-align:center;overflow:hidden;">
              <!-- Header Bar -->
              <table width="100%" border="0" cellpadding="0" cellspacing="0" style="margin-bottom:32px;">
                <tr>
                  <td align="left" style="font-weight:900;font-size:16px;letter-spacing:-0.5px;color:#0f172a;">
                    ${txt(brandLogo)}
                  </td>
                  <td align="right">
                    ${navLinks.map((l: string) => `<span style="font-size:11px;font-weight:600;color:#334155;margin-left:14px;">${txt(l)}</span>`).join('')}
                  </td>
                </tr>
              </table>

              <!-- Big Display Typography -->
              <h1 style="font-family:'Playfair Display', Georgia, serif;font-size:42px;font-weight:600;line-height:1.15;color:#0f172a;margin:0 0 28px 0;letter-spacing:-1px;">
                ${lines(headline)}
              </h1>

              <!-- Arched 3D Artwork Hero -->
              <div style="margin:0 auto;max-width:440px;background:#09090b;border-radius:180px 180px 24px 24px;overflow:hidden;border:2px dashed #3b82f6;padding:12px 12px 0 12px;box-shadow:0 20px 40px -15px rgba(0,0,0,0.5);">
                <img src="${image(heroImage)}" alt="Fashion Artwork" style="width:100%;height:auto;display:block;border-radius:170px 170px 16px 16px;" />
              </div>
            </div>
          </td>
        </tr>`;
    }

    case 'recommendation_grid': {
      const sectionTitle = content.title || 'Recommended for you';
      const items = Array.isArray(content.items) ? content.items : [
        { image: 'https://images.unsplash.com/photo-1634017839464-5c339ebe3cb4?w=400&auto=format&fit=crop&q=80', title: 'Cosmic Fluid', tag: 'Art Edition' },
        { image: 'https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?w=400&auto=format&fit=crop&q=80', title: 'Neon Core', tag: 'Limited' },
        { image: 'https://images.unsplash.com/photo-1633167606207-d840b5070fc2?w=400&auto=format&fit=crop&q=80', title: 'Chrome Sphere', tag: 'New Season' },
      ];

      return `
        <tr>
          <td style="padding:${padT}px ${padR}px ${padB}px ${padL}px;">
            <h3 style="font-family:'Playfair Display', Georgia, serif;font-size:22px;font-weight:600;color:#0f172a;text-align:center;margin:0 0 20px 0;">
              ${txt(sectionTitle)}
            </h3>
            <table width="100%" border="0" cellpadding="0" cellspacing="0">
              <tr>
                ${items
                  .map(
                    (it: any) => `
                  <td width="33.33%" class="stack-column" style="padding:0 6px;vertical-align:top;">
                    <div style="background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden;box-shadow:0 4px 12px rgba(0,0,0,0.04);">
                      <img src="${image(it.image)}" alt="${escapeAttr(it.title)}" style="width:100%;height:140px;object-fit:cover;display:block;" />
                      <div style="padding:10px 8px;text-align:center;">
                        <p style="font-size:12px;font-weight:700;color:#0f172a;margin:0;">${txt(it.title)}</p>
                        <p style="font-size:10px;color:#64748b;margin:2px 0 0 0;">${txt(it.tag)}</p>
                      </div>
                    </div>
                  </td>`
                  )
                  .join('')}
              </tr>
            </table>
          </td>
        </tr>`;
    }

    case 'columns': {
      const columns = (content as any)?.columns || [];
      if (!Array.isArray(columns) || columns.length === 0) return '';

      const gap = Number(styles.column_gap ?? 16);
      const colTds = columns.map((col: any) => {
        const width = Number(col.width) || Math.floor(100 / columns.length);
        const colContent = col.content;
        let innerHtml = '&nbsp;';

        if (colContent) {
          if (colContent.type === 'image' && (colContent.src || colContent.url)) {
            const imgUrl = colContent.src || colContent.url;
            const alt = colContent.alt || '';
            innerHtml = `<img src="${image(imgUrl)}" alt="${escapeAttr(alt)}" style="width:100%;max-width:100%;height:auto;display:block;border-radius:${styles.border_radius ?? 8}px;" />`;
          } else if (colContent.type === 'button') {
            const label = colContent.label || colContent.text || 'Click Here';
            const url = colContent.url || '#';
            const btnBg = styles.button_bg || theme.primary_color;
            const btnColor = styles.button_color || '#ffffff';
            innerHtml = `<table border="0" cellpadding="0" cellspacing="0" style="margin:0 auto;">
              <tr>
                <td align="center" style="border-radius:${styles.border_radius ?? 8}px;background-color:${btnBg};">
                  <a href="${link(url)}" target="_blank" style="font-size:13px;font-weight:bold;color:${btnColor};text-decoration:none;padding:10px 22px;display:inline-block;border-radius:${styles.border_radius ?? 8}px;">${txt(label)}</a>
                </td>
              </tr>
            </table>`;
          } else if (colContent.type === 'text') {
            const text = colContent.text || '';
            innerHtml = `<div style="font-size:${styles.font_size || 14}px;font-family:${styles.font_family || theme.font_family};color:${styles.text_color || textColor};line-height:${styles.line_height || 1.5};text-align:${styles.alignment || 'left'};">${lines(text)}</div>`;
          }
        }

        return `<td width="${width}%" class="stack-column" style="vertical-align:${styles.vertical_align || 'top'};">${innerHtml}</td>`;
      }).join(gap ? `<td class="stack-spacer" width="${gap}" style="width:${gap}px;font-size:1px;">&nbsp;</td>` : '\n');

      return `
        <tr>
          <td style="${containerStyle}">
            <table width="100%" border="0" cellpadding="0" cellspacing="0">
              <tr>
                ${colTds}
              </tr>
            </table>
          </td>
        </tr>`;
    }

    case 'html': {
      return `
        <tr>
          <td style="${containerStyle}">
            ${content.code || ''}
          </td>
        </tr>`;
    }

    case 'columns_4':
    case 'columns_2_1':
    case 'columns_1_2':
    case 'grid_2x2': {
      return `
        <tr>
          <td style="${containerStyle}">
            <table width="100%" border="0" cellpadding="0" cellspacing="0">
              <tr>
                <td style="padding:8px;background:#f8fafc;border:1px dashed #cbd5e1;border-radius:12px;text-align:center;font-size:12px;color:#64748b;">
                  ${txt(content.label || 'Multi-column container')}
                </td>
              </tr>
            </table>
          </td>
        </tr>`;
    }

    default:
      return '';
  }
}

/** The canvas shows a personalisation tag as a coloured chip; people receive only its value. */
const stripChips = (html: string) => html.replace(/<span[^>]*\bdata-merge-tag="[^"]*"[^>]*>([\s\S]*?)<\/span>/gi, '$1');

const renderRows = (blocks: EmailBlock[], theme: EmailGlobalTheme) =>
  stripChips(blocks.map((b) => renderBlockHtml(b, theme)).join('\n'));

/** AMP has its own picture tag and allows no Outlook comments. The real picture size is not known, so 16:9 is reserved. */
const toAmp = (html: string) =>
  html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<img\b([^>]*?)\/?>/gi, (_m, attrs: string) => {
      const src = /\bsrc="([^"]*)"/i.exec(attrs)?.[1] ?? '';
      const alt = /\balt="([^"]*)"/i.exec(attrs)?.[1] ?? '';
      return src ? `<amp-img src="${src}" alt="${alt}" width="600" height="338" layout="responsive"></amp-img>` : '';
    });

export function renderBlocksToHtml(
  blocks: EmailBlock[],
  theme: EmailGlobalTheme = DEFAULT_EMAIL_THEME,
): string {
  const renderedBlocks = renderRows(blocks, theme);
  // Styles that came with imported HTML, so its own responsive rules keep working.
  const importedCss = blocks.map((b) => b.content?.source_css).filter(Boolean).join('\n').replace(/<\/?style/gi, '');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title></title>
  <style>
    body, table, td, a { -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; }
    table, td { mso-table-lspace: 0pt; mso-table-rspace: 0pt; }
    img { -ms-interpolation-mode: bicubic; border: 0; height: auto; line-height: 100%; outline: none; text-decoration: none; }
    body { height: 100% !important; margin: 0 !important; padding: 0 !important; width: 100% !important; background-color: ${theme.canvas_bg}; font-family: ${theme.font_family}; }
    @media screen and (max-width: 600px) {
      .email-container { width: 100% !important; max-width: 100% !important; }
      .stack-column, td.stack-column, .grid-column {
        display: block !important;
        width: 100% !important;
        max-width: 100% !important;
        min-width: 100% !important;
        box-sizing: border-box !important;
        margin-bottom: 12px !important;
      }
      .stack-spacer, td.stack-spacer {
        display: none !important;
        width: 0 !important;
        height: 0 !important;
      }
      img {
        max-width: 100% !important;
        height: auto !important;
      }
    }
${importedCss}
  </style>
</head>
<body style="margin:0;padding:24px 0;background-color:${theme.canvas_bg};font-family:${theme.font_family};">
  <center>
    <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="max-width:${theme.max_width}px;" class="email-container">
      <tr>
        <td style="background-color:${theme.card_bg};border-radius:${theme.border_radius}px;overflow:hidden;box-shadow:0 4px 6px -1px rgba(0,0,0,0.05);">
          <table width="100%" border="0" cellpadding="0" cellspacing="0">
            ${renderedBlocks}
          </table>
        </td>
      </tr>
    </table>
  </center>
</body>
</html>`;
}

export function renderBlocksToAmpHtml(
  blocks: EmailBlock[],
  theme: EmailGlobalTheme = DEFAULT_EMAIL_THEME,
): string {
  const renderedBlocks = toAmp(renderRows(blocks, theme));

  return `<!doctype html>
<html ⚡4email data-css-strict>
<head>
  <meta charset="utf-8">
  <script async src="https://cdn.ampproject.org/v0.js"></script>
  <style amp4email-boilerplate>body{visibility:hidden}</style>
  <style amp-custom>
    body { background-color: ${theme.canvas_bg}; font-family: ${theme.font_family}; margin: 0; padding: 20px; }
    amp-img img { object-fit: contain; }
    .email-card { max-width: ${theme.max_width}px; margin: 0 auto; background: ${theme.card_bg}; border-radius: ${theme.border_radius}px; overflow: hidden; }
  </style>
</head>
<body>
  <div class="email-card">
    <table width="100%" border="0" cellpadding="0" cellspacing="0">
      ${renderedBlocks}
    </table>
  </div>
</body>
</html>`;
}

export function renderBlocksToPlainText(blocks: EmailBlock[]): string {
  // The timer's boxes read as one line in plain text.
  const readable = blocks.map((b): EmailBlock => {
    if (b.type !== 'countdown') return b;
    const ends = countdownParts(b.content.deadline).map((p) => p.value).join(' ');
    return { ...b, type: 'text', content: { text: [b.content.label, ends, b.content.subtext].filter(Boolean).map(txt).join('<br />') } };
  });
  return convertHtmlToPlainText(`<body>${renderRows(readable, DEFAULT_EMAIL_THEME)}</body>`);
}

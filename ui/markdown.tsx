import React from 'react';

function renderInline(value: string): React.ReactNode[] {
  return value
    .split(/(\*\*[^*\n]{1,1000}\*\*|`[^`\n]{1,1000}`)/g)
    .map((part, i) => {
      if (part.startsWith('**') && part.endsWith('**')) {
        return <strong key={i}>{part.slice(2, -2)}</strong>;
      }
      if (part.startsWith('`') && part.endsWith('`')) {
        return <code key={i}>{part.slice(1, -1)}</code>;
      }
      return part;
    });
}

function splitTableRow(line: string): string[] {
  return line
    .replace(/^\s*\||\|\s*$/g, '')
    .split('|')
    .map(cell => cell.trim());
}

/** Small Markdown renderer without HTML injection, URL loads, or links. */
function MarkdownView({body}: {body: string}) {
  const lines = body.split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const key = i;

    if (!line.trim()) {
      i++;
      continue;
    }

    if (line.startsWith('```')) {
      const content: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith('```')) {
        content.push(lines[i++]);
      }
      if (i < lines.length) i++;
      blocks.push(
        <pre className="md-code" key={key}>
          <code>{content.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    const heading = line.match(/^(#{1,4})\s+(.+)/);
    if (heading) {
      const Tag = ('h' + heading[1].length) as 'h1' | 'h2' | 'h3' | 'h4';
      blocks.push(<Tag key={key}>{renderInline(heading[2])}</Tag>);
      i++;
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const quote: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quote.push(lines[i++].replace(/^\s*>\s?/, ''));
      }
      blocks.push(
        <blockquote key={key}>
          {quote.map((s, n) => (
            <React.Fragment key={n}>
              {n > 0 && <br />}
              {renderInline(s)}
            </React.Fragment>
          ))}
        </blockquote>,
      );
      continue;
    }

    if (i + 1 < lines.length && line.includes('|') && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1])) {
      const headers = splitTableRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].includes('|')) {
        rows.push(splitTableRow(lines[i++]));
      }
      blocks.push(
        <div className="md-table" key={key}>
          <table>
            <thead>
              <tr>
                {headers.map((s, n) => (
                  <th key={n}>{renderInline(s)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, n) => (
                <tr key={n}>
                  {row.map((s, m) => (
                    <td key={m}>{renderInline(s)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    if (/^\s*[-*]\s+/.test(line)) {
      const list: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        list.push(lines[i++].replace(/^\s*[-*]\s+/, ''));
      }
      blocks.push(
        <ul key={key}>
          {list.map((s, n) => (
            <li key={n}>{renderInline(s)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const list: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        list.push(lines[i++].replace(/^\s*\d+\.\s+/, ''));
      }
      blocks.push(
        <ol key={key}>
          {list.map((s, n) => (
            <li key={n}>{renderInline(s)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    const content = [line];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,4}\s|```|\s*[-*]\s|\s*\d+\.\s|\s*>)/.test(lines[i]) &&
      !(i + 1 < lines.length && lines[i + 1].includes('|---'))
    ) {
      content.push(lines[i++]);
    }
    blocks.push(
      <p key={key}>
        {content.map((s, n) => (
          <React.Fragment key={n}>
            {n > 0 && <br />}
            {renderInline(s)}
          </React.Fragment>
        ))}
      </p>,
    );
  }

  return <div className="markdown">{blocks}</div>;
}

export const Markdown = React.memo(MarkdownView);

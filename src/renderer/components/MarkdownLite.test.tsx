import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MarkdownLite } from './MarkdownLite';

describe('MarkdownLite', () => {
  it('renders headings, paragraphs, lists, horizontal rules, and inline formatting safely', () => {
    const { container } = render(
      <MarkdownLite
        markdown={[
          '# Release 2.3.1',
          '',
          '## What Changed',
          '- Added **UpdatesReviewModal** and `MarkdownLite`.',
          '- Fixed *translation* strings.',
          '',
          '---',
          '',
          'Read [the notes](https://example.com/releases/2.3.1).',
        ].join('\n')}
      />
    );

    expect(screen.getByRole('heading', { level: 1, name: 'Release 2.3.1' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'What Changed' })).toBeInTheDocument();
    expect(container.querySelectorAll('ul li')).toHaveLength(2);
    expect(container.querySelector('strong')).toHaveTextContent('UpdatesReviewModal');
    expect(container.querySelector('code')).toHaveTextContent('MarkdownLite');
    expect(container.querySelector('em')).toHaveTextContent('translation');
    expect(container.querySelector('hr')).not.toBeNull();

    const link = screen.getByRole('link', { name: 'the notes' });
    expect(link).toHaveAttribute('href', 'https://example.com/releases/2.3.1');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('rejects non-http(s) URLs and routes valid links through onOpenExternalUrl', () => {
    const onOpenExternalUrl = vi.fn();
    render(
      <MarkdownLite
        markdown={[
          'Ignore [bad](javascript:alert) and [data](data:text/html,hi).',
          'Open [docs](https://example.com/docs).',
        ].join('\n')}
        onOpenExternalUrl={onOpenExternalUrl}
      />
    );

    expect(screen.queryByRole('link', { name: 'bad' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'data' })).toBeNull();
    expect(screen.getByText(/Ignore bad and data\./)).toBeInTheDocument();

    const docsLink = screen.getByRole('link', { name: 'docs' });
    fireEvent.click(docsLink);
    expect(onOpenExternalUrl).toHaveBeenCalledWith('https://example.com/docs');
  });

  it('escapes raw HTML tags as plain text instead of injecting DOM nodes', () => {
    const { container } = render(
      <MarkdownLite markdown={'<script>alert(1)</script><img src=x onerror=alert(1)>'} />
    );

    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('<script>alert(1)</script>');
  });

  it('blocks file:, shell:, javascript:, data:, and case/whitespace-variant URIs without calling onOpenExternalUrl', () => {
    const onOpenExternalUrl = vi.fn();
    const { container } = render(
      <MarkdownLite
        markdown={[
          '- [file link](file:///C:/Windows/System32/calc.exe)',
          '- [shell link](shell:cmd.exe)',
          '- [js mixed](JaVaScRiPt:alert(1))',
          '- [data upper](DATA:text/html,<script>alert(1)</script>)',
          '- [ws js](  javascript:alert(1)  )',
          '- [tab js](java\tscript:alert(1))',
          '- [file upper](FILE:///etc/passwd)',
          '- [shell upper](SHELL:open)',
          '- [safe http](http://example.com/readme)',
          '- [safe https](https://example.com/changelog)',
        ].join('\n')}
        onOpenExternalUrl={onOpenExternalUrl}
      />
    );

    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(2);
    expect(links[0]).toHaveAttribute('href', 'http://example.com/readme');
    expect(links[1]).toHaveAttribute('href', 'https://example.com/changelog');

    // Clicking any non-link list item must never trigger onOpenExternalUrl
    const listItems = container.querySelectorAll('li');
    for (let i = 0; i < 8; i++) {
      fireEvent.click(listItems[i]);
    }
    expect(onOpenExternalUrl).not.toHaveBeenCalled();

    fireEvent.click(links[1]);
    expect(onOpenExternalUrl).toHaveBeenCalledTimes(1);
    expect(onOpenExternalUrl).toHaveBeenCalledWith('https://example.com/changelog');
  });

  it('renders GFM tables, h4 headings, ordered lists, and nested inline code', () => {
    const { container } = render(
      <MarkdownLite
        markdown={[
          '#### Curated Ollama Models',
          '',
          '1. Pull a model with `ollama pull gemma4:12b`.',
          '2. Set **Ollama Server URL** to `http://127.0.0.1:11434/v1`.',
          '',
          '| VRAM | R18 | Model |',
          '| :--- | :--- | :--- |',
          '| 8 GB | ✅ | `eriktonon/qwen3.8-uncensored:9b` |',
          '| 12 GB | ❌ | `gemma4:12b` |',
        ].join('\n')}
      />
    );

    expect(screen.getByRole('heading', { level: 4, name: 'Curated Ollama Models' })).toBeInTheDocument();
    expect(container.querySelectorAll('ol li')).toHaveLength(2);
    expect(container.querySelector('.md-table-wrap table')).not.toBeNull();
    expect(container.querySelectorAll('tbody tr')).toHaveLength(2);
    expect(container.querySelectorAll('tbody td code')).toHaveLength(2);
  });

  it('copies fenced code block text via the copy button', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    render(<MarkdownLite markdown={'```text\nollama pull gemma4:12b\n```'} />);

    const copyBtn = screen.getByRole('button', { name: 'Copy code' });
    fireEvent.click(copyBtn);
    expect(writeText).toHaveBeenCalledWith('ollama pull gemma4:12b');
  });
});

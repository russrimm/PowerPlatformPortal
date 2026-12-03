/**
 * Sanitizer behavior that the portal depends on when it renders HTML from
 * ServiceNow articles, model output and release-plan feeds. These tests describe
 * what must stay true across isomorphic-dompurify / DOMPurify upgrades.
 */
import { describe, expect, it } from 'vitest'

import { sanitizeAssistantChatHtml, sanitizeHtml, sanitizeKnowledgeArticleHtml } from '@/lib/sanitize'

const ATTACKS = [
  '<img src=x onerror=alert(1)>',
  '<script>alert(1)</script>',
  '<svg onload=alert(1)>',
  '<svg><script>alert(1)</script></svg>',
  '<iframe src="javascript:alert(1)"></iframe>',
  '<a href="javascript:alert(1)">x</a>',
  '<a href="  JaVaScRiPt:alert(1)">x</a>',
  '<a href="data:text/html,<script>alert(1)</script>">x</a>',
  '<math><mtext><table><mglyph><style><img src=x onerror=alert(1)>',
  '<form><math><mtext></form><form><mglyph><style></math><img src onerror=alert(1)>',
  '<noscript><p title="</noscript><img src=x onerror=alert(1)>">',
  '<div onclick="alert(1)" onmouseover="alert(1)">x</div>',
  '<object data="javascript:alert(1)"></object>',
  '<embed src="javascript:alert(1)">',
  '<base href="https://attacker.example/">',
  '<meta http-equiv="refresh" content="0;url=https://attacker.example/">',
]

const EXECUTABLE = /<script|<iframe|<object|<embed|<base|<meta|\son\w+\s*=|javascript:|data:text\/html/i

describe('sanitizeHtml', () => {
  it.each(ATTACKS)('removes executable content from %s', (attack) => {
    expect(sanitizeHtml(`<p>before</p>${attack}<p>after</p>`)).not.toMatch(EXECUTABLE)
  })

  it('keeps ordinary formatting and text', () => {
    const clean = sanitizeHtml('<p>Hello <strong>world</strong></p><ul><li>one</li></ul>')
    expect(clean).toContain('<strong>world</strong>')
    expect(clean).toContain('<li>one</li>')
  })
})

describe('sanitizeKnowledgeArticleHtml', () => {
  it.each(ATTACKS)('removes executable content from %s', (attack) => {
    expect(sanitizeKnowledgeArticleHtml(`<p>before</p>${attack}`)).not.toMatch(EXECUTABLE)
  })

  it('drops images, styles and classes, and keeps structure, tables and links', () => {
    const clean = sanitizeKnowledgeArticleHtml(
      '<h2 class="x" style="color:red">Title</h2><img src="https://tracker.example/p.png"><table><tr><td>cell</td></tr></table><a href="https://example.test/kb">link</a>',
    )
    expect(clean).not.toMatch(/<img|style=|class=/)
    expect(clean).toContain('<td>cell</td>')
    expect(clean).toContain('<h2>Title</h2>')
  })

  it('opens every surviving link in a new tab without the opener', () => {
    const clean = sanitizeKnowledgeArticleHtml('<a href="https://example.test/kb" target="_self" rel="opener">link</a>')
    expect(clean).toContain('target="_blank"')
    expect(clean).toContain('rel="noopener noreferrer"')
    expect(clean).not.toContain('opener"')
  })

  it('removes data attributes', () => {
    expect(sanitizeKnowledgeArticleHtml('<p data-secret="1">x</p>')).not.toContain('data-secret')
  })
})

describe('sanitizeAssistantChatHtml', () => {
  it.each(ATTACKS)('removes executable content from %s', (attack) => {
    expect(sanitizeAssistantChatHtml(`<p>before</p>${attack}`)).not.toMatch(EXECUTABLE)
  })

  it('keeps only the knowledge-article button attributes and forces type="button"', () => {
    const clean = sanitizeAssistantChatHtml(
      '<button type="submit" onclick="alert(1)" data-article-id="KB0001" data-kb-article="1" data-other="2" formaction="https://attacker.example/">Open</button>',
    )
    expect(clean).toContain('type="button"')
    expect(clean).toContain('data-article-id="KB0001"')
    expect(clean).toContain('data-kb-article="1"')
    expect(clean).not.toMatch(/onclick|data-other|formaction|submit/)
  })

  it('does not leak its link policy into later calls', () => {
    sanitizeAssistantChatHtml('<a href="https://example.test">x</a>')
    expect(sanitizeHtml('<a href="https://example.test">x</a>')).not.toContain('target="_blank"')
  })
})

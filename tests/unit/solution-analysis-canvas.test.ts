import { describe, expect, it } from 'vitest'
import { contrastRatio, minimumContrast, parseColorFormula, parseHex } from '@/lib/power-platform/solution-analysis/colors'
import { callArguments, scanFormula, tokenize } from '@/lib/power-platform/solution-analysis/formula'
import { analyzeCanvasApp, analyzeParsedApp } from '@/lib/power-platform/solution-analysis/canvas-rules'
import { parseCanvasApp, parsePowerFxYaml } from '@/lib/power-platform/solution-analysis/canvas-parse'
import { buildMsapp, type FixtureApp, type FixtureControl } from '../support/solutionFixtures'

const PATH = 'CanvasApps/fab_inspections_DocumentUri.msapp'

function analyze(app: FixtureApp) {
  return analyzeCanvasApp(PATH, buildMsapp(app))
}

function rulesOf(result: ReturnType<typeof analyze>): string[] {
  return result.findings.map((finding) => finding.ruleId)
}

function screen(children: FixtureControl[], rules: Record<string, string> = {}): FixtureControl {
  return { name: 'Screen1', rules, children }
}

describe('Power Fx scanner', () => {
  it('ignores code inside strings and comments and keeps doubled quotes', () => {
    const facts = scanFormula('=Set(a, "Len(x) ""quoted"""); // Trim(y)\n/* Text(z) */ Set(b, 1)')
    expect(facts.functionUsage).toEqual({ Set: 2 })
    expect(facts.strings[0].value).toBe('Len(x) "quoted"')
    expect(facts.statements).toHaveLength(2)
  })

  it('reads quoted identifiers and nested call depth', () => {
    const facts = scanFormula("If(a, If(b, If(c, If(d, 'My Table'.Name, 1), 2), 3), 4)")
    expect(facts.maxIfDepth).toBe(4)
    expect(facts.identifiers.has('My Table')).toBe(true)
    const outer = facts.calls[0]
    expect(callArguments(facts, outer)).toHaveLength(3)
  })

  it('reports unbalanced input instead of throwing', () => {
    expect(scanFormula('If(a, (b').balanced).toBe(false)
    expect(scanFormula('a))').balanced).toBe(false)
  })

  it('scans pathological input in linear time', () => {
    const hostile = `${'If('.repeat(5_000)}${'"'.repeat(30_000)}${"'".repeat(30_000)}${'/*'.repeat(10_000)}`
    const started = Date.now()
    const facts = scanFormula(hostile)
    expect(Date.now() - started).toBeLessThan(2_000)
    expect(facts.truncated || facts.tokens.length > 0).toBe(true)
    const huge = scanFormula(`=Set(a, ${'1+'.repeat(200_000)}1)`)
    expect(huge.truncated).toBe(true)
    expect(tokenize('a\u0000b').length).toBeGreaterThan(0)
  })
})

describe('colors and contrast', () => {
  it('computes WCAG contrast ratios', () => {
    expect(contrastRatio({ r: 0, g: 0, b: 0, a: 1 }, { r: 255, g: 255, b: 255, a: 1 })).toBe(21)
    expect(contrastRatio({ r: 255, g: 255, b: 255, a: 1 }, { r: 255, g: 255, b: 255, a: 1 })).toBe(1)
    const grayOnWhite = contrastRatio(parseHex('#777777')!, parseHex('#FFFFFF')!)
    expect(grayOnWhite).toBeCloseTo(4.48, 1)
    expect(minimumContrast(18, false)).toBe(3)
    expect(minimumContrast(14, true)).toBe(3)
    expect(minimumContrast(12, false)).toBe(4.5)
  })

  it('parses only literal color formulas', () => {
    expect(parseColorFormula('RGBA(255, 0, 0, 1)')).toEqual({ kind: 'literal', color: { r: 255, g: 0, b: 0, a: 1 } })
    expect(parseColorFormula('ColorValue("#00FF0080")')).toMatchObject({ kind: 'literal', color: { g: 255 } })
    expect(parseColorFormula('Color.Navy')).toMatchObject({ kind: 'literal', color: { b: 128 } })
    expect(parseColorFormula('Color.NotARealColor')).toEqual({ kind: 'unknown-name' })
    expect(parseColorFormula('App.Theme.Colors.Primary')).toEqual({ kind: 'not-literal' })
    expect(parseColorFormula('RGBA(varR, 0, 0, 1)')).toEqual({ kind: 'not-literal' })
    expect(parseColorFormula('RGBA(300, 0, 0, 1)')).toEqual({ kind: 'not-literal' })
  })
})

describe('canvas formula rules', () => {
  it('FX-DELEG-001 flags Len and Trim inside a Filter on a data source, and only there', () => {
    const positive = analyze({
      dataSources: ['Inspections'],
      screens: [screen([{ name: 'Gallery1', template: 'gallery', rules: { Items: 'Filter(Inspections, Len(Title) > 3)' } }])],
    })
    expect(rulesOf(positive)).toContain('FX-DELEG-001')
    const finding = positive.findings.find((entry) => entry.ruleId === 'FX-DELEG-001')!
    expect(finding.locationText).toBe('Fabrikam Inspections > Screen1 > Gallery1 > Items')
    expect(finding.confidence).toBe('medium')
    expect(finding.docUrl).toMatch(/^https:\/\/learn\.microsoft\.com\//)

    const collection = analyze({
      dataSources: ['Inspections'],
      screens: [screen([{ name: 'Gallery1', template: 'gallery', rules: { Items: 'Filter(colLocal, Len(Title) > 3)' } }])],
    })
    expect(rulesOf(collection)).not.toContain('FX-DELEG-001')

    const delegable = analyze({
      dataSources: ['Inspections'],
      screens: [screen([{ name: 'Gallery1', template: 'gallery', rules: { Items: 'Filter(Inspections, StartsWith(Title, TextInput1.Text))' } }])],
    })
    expect(rulesOf(delegable)).not.toContain('FX-DELEG-001')
  })

  it('FX-DELEG-002 flags copying a whole data source into a collection', () => {
    expect(rulesOf(analyze({
      dataSources: ['Inspections'],
      screens: [screen([], { OnVisible: 'ClearCollect(colAll, Inspections)' })],
    }))).toContain('FX-DELEG-002')
    expect(rulesOf(analyze({
      dataSources: ['Inspections'],
      screens: [screen([], { OnVisible: 'ClearCollect(colOpen, Filter(Inspections, Status = "Open"))' })],
    }))).not.toContain('FX-DELEG-002')
  })

  it('FX-PERF-001 and FX-PERF-002 flag heavy App.OnStart with Navigate', () => {
    const heavy = analyze({
      dataSources: ['Inspections'],
      onStart: 'Set(varUser, User().Email); Navigate(HomeScreen)',
      screens: [screen([])],
    })
    expect(rulesOf(heavy)).toEqual(expect.arrayContaining(['FX-PERF-001', 'FX-PERF-002']))
    const light = analyze({ startScreen: 'If(Param("Admin") = "1", AdminScreen, HomeScreen)', screens: [screen([])] })
    expect(rulesOf(light)).not.toContain('FX-PERF-001')
    expect(light.summary.goodPractices).toContain('Uses App.StartScreen to choose the first screen')
  })

  it('FX-PERF-003 flags sequential collections and accepts Concurrent', () => {
    const sequential = analyze({
      dataSources: ['Inspections', 'Sites'],
      screens: [screen([], { OnVisible: 'ClearCollect(colA, Inspections); ClearCollect(colB, Sites)' })],
    })
    expect(rulesOf(sequential)).toContain('FX-PERF-003')
    const concurrent = analyze({
      dataSources: ['Inspections', 'Sites'],
      screens: [screen([], { OnVisible: 'Concurrent(ClearCollect(colA, Inspections), ClearCollect(colB, Sites))' })],
    })
    expect(rulesOf(concurrent)).not.toContain('FX-PERF-003')
    expect(concurrent.summary.goodPractices).toContain('Uses Concurrent() to parallelize independent calls')
  })

  it('FX-PERF-004 flags per-row lookups only inside a gallery', () => {
    const lookup = 'LookUp(Sites, ID = ThisItem.SiteId).Name'
    const inGallery = analyze({
      dataSources: ['Sites'],
      screens: [screen([{ name: 'Gallery1', template: 'gallery', children: [{ name: 'Label1', rules: { Text: lookup } }] }])],
    })
    expect(rulesOf(inGallery)).toContain('FX-PERF-004')
    const outside = analyze({ dataSources: ['Sites'], screens: [screen([{ name: 'Label1', rules: { Text: lookup } }])] })
    expect(rulesOf(outside)).not.toContain('FX-PERF-004')
  })

  it('FX-PERF-005 flags a call repeated three times', () => {
    const call = 'LookUp(Sites, ID = 1).Name'
    expect(rulesOf(analyze({ dataSources: ['Sites'], screens: [screen([{ name: 'Label1', rules: { Text: `${call} & ${call} & ${call}` } }])] })))
      .toContain('FX-PERF-005')
    expect(rulesOf(analyze({ dataSources: ['Sites'], screens: [screen([{ name: 'Label1', rules: { Text: `${call} & ${call}` } }])] })))
      .not.toContain('FX-PERF-005')
  })

  it('FX-READ-001 and FX-READ-002 flag deep If chains and very long formulas', () => {
    const nested = 'If(a, 1, If(b, 2, If(c, 3, If(d, 4, 5))))'
    expect(rulesOf(analyze({ screens: [screen([{ name: 'Label1', rules: { Text: nested } }])] }))).toContain('FX-READ-001')
    expect(rulesOf(analyze({ screens: [screen([{ name: 'Label1', rules: { Text: 'If(a, 1, If(b, 2, 3))' } }])] }))).not.toContain('FX-READ-001')
    const long = `Set(x, ${Array.from({ length: 400 }, (_, i) => `"part${i}"`).join(' & ')})`
    expect(rulesOf(analyze({ screens: [screen([{ name: 'Button1', rules: { OnSelect: long } }])] }))).toContain('FX-READ-002')
  })

  it('FX-ERR-001 flags writes without error handling', () => {
    expect(rulesOf(analyze({ dataSources: ['Inspections'], screens: [screen([{ name: 'Button1', rules: { OnSelect: 'Patch(Inspections, Defaults(Inspections), {Title: "x"})' } }])] })))
      .toContain('FX-ERR-001')
    expect(rulesOf(analyze({ dataSources: ['Inspections'], screens: [screen([{ name: 'Button1', rules: { OnSelect: 'IfError(Patch(Inspections, Defaults(Inspections), {Title: "x"}), Notify("Failed"))' } }])] })))
      .not.toContain('FX-ERR-001')
  })

  it('FX-SEC rules report location and never the literal value', () => {
    const secret = 'sk-FABRIKAMNOTAREALKEY0123456789abcdef'
    const result = analyze({
      screens: [screen([{ name: 'Button1', rules: { OnSelect: `Set(apiKey, "${secret}"); Launch("http://api.fabrikam.example/x")` } }])],
    })
    expect(rulesOf(result)).toEqual(expect.arrayContaining(['FX-SEC-001', 'FX-SEC-002']))
    expect(JSON.stringify(result)).not.toContain(secret)
    expect(JSON.stringify(result)).not.toContain('api.fabrikam.example')
    expect(result.findings.find((finding) => finding.ruleId === 'FX-SEC-001')!.evidence).toContain('secret-like literal found')
  })

  it('FX-SEC-003 flags SQL text built by concatenation only', () => {
    expect(rulesOf(analyze({ screens: [screen([{ name: 'Button1', rules: { OnSelect: 'Set(q, "SELECT Name FROM Sites WHERE Id = " & TextInput1.Text)' } }])] })))
      .toContain('FX-SEC-003')
    expect(rulesOf(analyze({ screens: [screen([{ name: 'Button1', rules: { OnSelect: 'Set(q, "SELECT Name FROM Sites")' } }])] })))
      .not.toContain('FX-SEC-003')
  })

  it('FX-ENV-001 flags URL, GUID and email literals without echoing them', () => {
    const result = analyze({
      screens: [screen([{ name: 'Button1', rules: { OnSelect: 'Launch("https://fabrikam.sharepoint.example/sites/Inspect"); Set(owner, "alex@fabrikam.example"); Set(id, "00000000-0000-0000-0000-000000000042")' } }])],
    })
    const finding = result.findings.find((entry) => entry.ruleId === 'FX-ENV-001')!
    expect(finding).toBeDefined()
    expect(JSON.stringify(result)).not.toContain('fabrikam.sharepoint.example')
    expect(JSON.stringify(result)).not.toContain('alex@fabrikam.example')
    expect(rulesOf(analyze({ screens: [screen([{ name: 'Button1', rules: { OnSelect: 'Set(a, "hello")' } }])] }))).not.toContain('FX-ENV-001')
  })

  it('FX-ACC rules check TabIndex and interactive icons', () => {
    const result = analyze({
      screens: [screen([
        { name: 'Icon1', template: 'icon', rules: { OnSelect: 'Back()' } },
        { name: 'Icon2', template: 'icon', rules: { OnSelect: 'Back()', AccessibleLabel: '"Go back"' } },
        { name: 'Input1', template: 'text', rules: { TabIndex: '3' } },
        { name: 'Input2', template: 'text', rules: { TabIndex: '0' } },
      ])],
    })
    const accessibility = result.findings.filter((finding) => finding.category === 'accessibility')
    expect(accessibility.map((finding) => `${finding.ruleId}:${finding.location.control}`).sort()).toEqual(['FX-ACC-001:Icon1', 'FX-ACC-002:Input1'])
  })

  it('FX-STATE-001 flags heavy variable use', () => {
    const many = Array.from({ length: 45 }, (_, i) => `Set(v${i}, ${i})`).join('; ')
    expect(rulesOf(analyze({ screens: [screen([{ name: 'Button1', rules: { OnSelect: many } }])] }))).toContain('FX-STATE-001')
  })

  it('de-duplicates identical findings from repeated locations', () => {
    const result = analyze({ dataSources: ['Inspections'], screens: [screen([{ name: 'Gallery1', template: 'gallery', rules: { Items: 'Filter(Inspections, Len(A) > 1 && Len(B) > 1)' } }])] })
    expect(rulesOf(result).filter((id) => id === 'FX-DELEG-001')).toHaveLength(2)
  })
})

describe('theme and accessibility analysis', () => {
  it('computes contrast for hard-coded pairs and shows ratio and minimum', () => {
    const result = analyze({
      screens: [screen([
        { name: 'LowContrast', rules: { Color: 'RGBA(119, 119, 119, 1)', Fill: 'RGBA(255, 255, 255, 1)', Size: '12' } },
        { name: 'Large', rules: { Color: 'RGBA(119, 119, 119, 1)', Fill: 'RGBA(255, 255, 255, 1)', Size: '20' } },
        { name: 'Good', rules: { Color: 'RGBA(0, 0, 0, 1)', Fill: 'RGBA(255, 255, 255, 1)' } },
        { name: 'Transparent', rules: { Color: 'RGBA(0, 0, 0, 1)', Fill: 'RGBA(255, 255, 255, 0.5)' } },
        { name: 'Themed', rules: { Color: 'App.Theme.Colors.Primary', Fill: 'RGBA(255, 255, 255, 1)' } },
      ])],
    })
    const failures = result.findings.filter((finding) => finding.ruleId === 'TH-CONTRAST-001')
    expect(failures.map((finding) => finding.location.control)).toEqual(['LowContrast'])
    expect(failures[0].evidence).toBe('#777777 on #FFFFFF: 4.48:1 (minimum 4.5:1)')
    const pairs = result.summary.theme.contrast
    expect(pairs).toHaveLength(3)
    expect(pairs.find((pair) => pair.location.includes('Large'))!.passes).toBe(true)
    expect(result.summary.theme.contrastSkipped).toBeGreaterThanOrEqual(2)
  })

  it('summarizes the palette, fonts, hard-coded versus themed colors and layout', () => {
    const controls: FixtureControl[] = Array.from({ length: 12 }, (_, i) => ({
      name: `Label${i}`,
      rules: { Color: 'RGBA(10, 20, 30, 1)', Fill: i === 0 ? 'varBrand' : 'RGBA(250, 250, 250, 1)', Font: i % 2 ? 'Font.Lato' : "Font.'Open Sans'", Size: String(10 + i) },
    }))
    const result = analyze({
      properties: { Name: 'Fabrikam Inspections', DocumentLayoutScaleToFit: true, DocumentLayoutLockOrientation: true, DefaultConnectedDataSourceMaxGetRowsCount: 2000, AppPreviewFlagsKey: ['delayloadscreens', 'enhanceddelegation'] },
      screens: [screen(controls)],
    })
    const theme = result.summary.theme
    expect(theme.palette[0]).toMatchObject({ hex: '#0A141E', count: 12 })
    expect(theme.hardCodedColors).toBe(23)
    expect(theme.themedColors).toBe(1)
    expect(Object.keys(theme.fontFamilies).sort()).toEqual(['Lato', 'Open Sans'])
    expect(rulesOf(result)).toEqual(expect.arrayContaining(['TH-COLOR-001', 'TH-FONT-001', 'TH-LAYOUT-001', 'PERF-001', 'ENG-001']))
    expect(result.summary.previewFlags).toEqual(['delayloadscreens', 'enhanceddelegation'])
    expect(result.summary.layout).toMatchObject({ scaleToFit: true, lockOrientation: true, dataRowLimit: 2000 })
  })

  it('counts classic versus PCF-based controls', () => {
    const classic: FixtureControl[] = Array.from({ length: 12 }, (_, i) => ({ name: `Btn${i}`, template: 'button', rules: { Text: '"x"' } }))
    const result = analyze({ screens: [screen(classic)] })
    expect(result.summary.theme.classicControls).toBe(12)
    expect(rulesOf(result)).toContain('TH-CLASSIC-001')
    const modern = analyze({
      screens: [screen(Array.from({ length: 12 }, (_, i) => ({ name: `Btn${i}`, templateId: 'http://microsoft.com/appmagic/powercontrol', template: 'pcfbutton', rules: { Text: '"x"' } })))],
    })
    expect(modern.summary.theme.pcfControls).toBe(12)
    expect(rulesOf(modern)).not.toContain('TH-CLASSIC-001')
  })
})

describe('engine, structure and performance fields', () => {
  it('reads engine fields from Header.json and Properties.json', () => {
    const result = analyze({ screens: [screen([])] })
    expect(result.summary.engine).toMatchObject({
      docVersion: '1.338', minVersionToLoad: '1.331', msappStructureVersion: '2.4', originatingVersion: '1.300', lastSavedUtc: '2026-01-15T10:00:00Z',
    })
    expect(result.summary.engine.sources).toEqual(['Header.json', 'Properties.json'])
    expect(result.summary.version).toBe('1.338')
  })

  it('leaves engine fields undefined when the files are missing or odd', () => {
    const missing = analyze({ header: null, properties: null, screens: [screen([])] })
    expect(missing.summary.engine.docVersion).toBeUndefined()
    expect(missing.summary.engine.sources).toEqual([])
    const odd = analyze({ header: { DocVersion: { nested: true }, MinVersionToLoad: 7 }, properties: { AppPreviewFlagsKey: 'delayloadscreens' }, screens: [screen([])] })
    expect(odd.summary.engine.docVersion).toBeUndefined()
    expect(odd.summary.engine.minVersionToLoad).toBe('7')
    expect(odd.summary.previewFlags).toEqual([])
    expect(rulesOf(odd)).not.toContain('ENG-001')
  })

  it('flags large media, many controls and many data sources', () => {
    const controls = Array.from({ length: 305 }, (_, i) => ({ name: `L${i}`, rules: { Text: '"x"' } }))
    const result = analyze({
      dataSources: Array.from({ length: 16 }, (_, i) => `DS${i}`),
      media: [{ name: 'hero.png', bytes: 1_300_000 }, { name: 'icon.png', bytes: 2_000 }],
      screens: [screen(controls)],
    })
    expect(rulesOf(result)).toEqual(expect.arrayContaining(['PERF-002', 'PERF-003', 'PERF-004']))
    expect(result.summary.media.count).toBe(2)
    expect(result.summary.media.largest[0]).toMatchObject({ path: 'Assets/Images/hero.png', bytes: 1_300_000 })
    expect(result.summary.controlStats.perScreen.Screen1).toBe(305)
    expect(result.summary.formulaStats.longest.length).toBeGreaterThan(0)
  })

  it('reports per-screen and per-app formula statistics', () => {
    const result = analyze({
      screens: [
        screen([{ name: 'Label1', rules: { Text: 'If(a, 1, 2)' } }]),
        { name: 'Screen2', rules: { OnVisible: 'Set(x, 1)' } },
      ],
    })
    expect(result.summary.formulaStats.formulaCount).toBe(2)
    expect(result.summary.formulaStats.functionUsage).toEqual({ If: 1, Set: 1 })
    expect(result.summary.screenStats.map((entry) => entry.screen)).toEqual(['Screen1', 'Screen2'])
    expect(result.summary.screens).toEqual(['Screen1', 'Screen2'])
  })

  it('reports an unreadable archive as an error, never as an empty success', () => {
    const result = analyzeCanvasApp(PATH, Buffer.from('not a zip'))
    expect(result.summary.error).toBeDefined()
    expect(result.summary.formulasAnalyzed).toBe(0)
  })
})

describe('Power Fx YAML layouts', () => {
  it('reads Power Apps YAML (.pa.yaml) properties, controls and multi-line formulas', () => {
    const yaml = `Screens:
  Screen1:
    Properties:
      Fill: =RGBA(255, 255, 255, 1)
    Children:
      - Button1:
          Control: Classic/Button@2.2.0
          Properties:
            OnSelect: |-
              =Set(a, 1);
              Navigate(Screen2)
            Text: ="Go"
      - Gallery1:
          Control: Gallery@2.15.0
          Children:
            - Label1:
                Control: Label@2.5.1
                Properties:
                  Text: =LookUp(Sites, ID = ThisItem.ID).Name
App:
  Properties:
    OnStart: =Set(x, 1)
`
    const controls = parsePowerFxYaml(yaml, 'fallback')
    const byName = Object.fromEntries(controls.map((entry) => [entry.name, entry]))
    expect(byName.Screen1.style).toBe('screen')
    expect(byName.Screen1.formulas.Fill).toBe('RGBA(255, 255, 255, 1)')
    expect(byName.Button1.style).toBe('classic')
    expect(byName.Button1.formulas.OnSelect).toContain('Navigate(Screen2)')
    expect(byName.Button1.formulas.Text).toBe('"Go"')
    expect(byName.Label1.insideGallery).toBe(true)
    expect(byName.App.style).toBe('app')
    expect(byName.App.screen).toBe('App')
  })

  it('reads unpacked .fx.yaml sources through a msapp', () => {
    const msapp = buildMsapp({
      dataSources: ['Sites'],
      extra: {
        'Src/Screen1.fx.yaml': `Screen1 As screen:
    OnVisible: =ClearCollect(colA, Sites)

    Gallery1 As gallery:
        Label1 As label:
            Text: =LookUp(Sites, ID = ThisItem.ID).Name
`,
      },
    })
    const parsed = parseCanvasApp(PATH, msapp)
    const result = analyzeParsedApp(PATH, parsed)
    expect(result.findings.map((finding) => finding.ruleId)).toEqual(expect.arrayContaining(['FX-DELEG-002', 'FX-PERF-004']))
  })
})

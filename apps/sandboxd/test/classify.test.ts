import { describe, expect, it } from 'vitest'

import { classify } from '../src/l0.ts'

describe('tier classification', () => {
  it('keeps file and text builtins on L0', () => {
    expect(classify('ls -la /task && cat notes.md | jq .a').tier).toBe('L0')
    expect(classify('echo x > /task/a.txt; sed -i s/a/b/ /task/a.txt').tier).toBe('L0')
    expect(classify('F=1 grep -n x /task/a.txt').tier).toBe('L0')
  })

  it('escalates programs outside the builtin table', () => {
    expect(classify('git clone https://example.com/r').tier).toBe('L1')
    expect(classify('npm install').tier).toBe('L1')
    expect(classify('ls /task | gcc -o /task/a a.c').tier).toBe('L1')
  })

  it('escalates command substitution and quotes it stays out of', () => {
    expect(classify('echo $(date)').tier).toBe('L1')
  })

  it('keeps only simple single-line Python on L0', () => {
    expect(classify("python3 -c 'print(6*7)'").tier).toBe('L0')
    expect(classify("python3 -c 'import json; print(json.dumps({}))'").tier).toBe('L1')
    expect(classify("python3 script.py").tier).toBe('L0')
    expect(classify("python3 - <<'PY'\nimport json\nprint(1)\nPY").tier).toBe('L1')
    expect(classify("python3 -c 'import numpy; print(numpy.arange(3))'").tier).toBe('L1')
  })

  it('sends real CPython invocations to L1', () => {
    expect(classify('python3 -m pip install requests').tier).toBe('L1')
    expect(classify('python3 -m venv /tmp/v').tier).toBe('L1')
    expect(classify('python3 -m http.server 8000').tier).toBe('L1')
    expect(classify('pip install pandas').tier).toBe('L1')
    expect(classify('python3 -').tier).toBe('L1')
  })

  it('ignores keywords and redirect prefixes', () => {
    expect(classify('for f in *; do wc -l "$f"; done').tier).toBe('L0')
    expect(classify('2>/dev/null ls /task').tier).toBe('L0')
  })
})

// Safe recursive-descent mathematical expression parser & evaluator.
// Does NOT use eval(), new Function(), or any dynamic code execution.

export type CalcToken =
  | { type: 'number'; value: number }
  | { type: 'op'; value: '+' | '-' | '*' | '/' }
  | { type: 'percent' }
  | { type: 'lparen' }
  | { type: 'rparen' };

export type CalculatorEvalResult =
  | { ok: true; value: number; formatted: string }
  | { ok: false; error: string };

const MAX_MAGNITUDE = 1e15;

export function normalizeCalcInput(raw: string): string {
  return raw
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/−/g, '-')
    .replace(/\s+/g, '');
}

export function cleanFloatPrecision(value: number): number {
  if (!Number.isFinite(value)) return value;
  if (Object.is(value, -0) || Math.abs(value) < 1e-13) return 0;
  return Number(value.toPrecision(12));
}

export function formatCalculatorNumber(value: number): string {
  if (!Number.isFinite(value)) return 'Error';
  const cleaned = cleanFloatPrecision(value);
  if (Math.abs(cleaned) >= 1e12 || (Math.abs(cleaned) > 0 && Math.abs(cleaned) < 1e-7)) {
    return cleaned.toExponential(6).replace(/\.?0+e/, 'e');
  }
  return cleaned.toLocaleString('en-US', {
    maximumFractionDigits: 8,
  });
}

export function formatCalculatorRawValue(value: number): string {
  if (!Number.isFinite(value)) return '';
  return String(cleanFloatPrecision(value));
}

function tokenizeExpression(expr: string): { ok: true; tokens: CalcToken[] } | { ok: false; error: string } {
  const clean = normalizeCalcInput(expr);
  if (!clean) {
    return { ok: false, error: 'Enter an expression' };
  }

  const tokens: CalcToken[] = [];
  let i = 0;
  let openParens = 0;

  while (i < clean.length) {
    const ch = clean[i];

    if ((ch >= '0' && ch <= '9') || ch === '.') {
      let numStr = '';
      let dotCount = 0;
      while (i < clean.length && ((clean[i] >= '0' && clean[i] <= '9') || clean[i] === '.')) {
        if (clean[i] === '.') {
          dotCount += 1;
          if (dotCount > 1) {
            return { ok: false, error: 'Invalid decimal number' };
          }
        }
        numStr += clean[i];
        i += 1;
      }
      if (numStr === '.') {
        return { ok: false, error: 'Invalid decimal point' };
      }
      const parsed = Number(numStr);
      if (!Number.isFinite(parsed)) {
        return { ok: false, error: 'Number out of range' };
      }
      // Implicit multiplication e.g. "(2+3)4" or "10%2"
      const prev = tokens[tokens.length - 1];
      if (prev && (prev.type === 'rparen' || prev.type === 'percent')) {
        tokens.push({ type: 'op', value: '*' });
      }
      tokens.push({ type: 'number', value: parsed });
      continue;
    }

    if (ch === '(') {
      const prev = tokens[tokens.length - 1];
      if (prev && (prev.type === 'number' || prev.type === 'rparen' || prev.type === 'percent')) {
        tokens.push({ type: 'op', value: '*' });
      }
      openParens += 1;
      tokens.push({ type: 'lparen' });
      i += 1;
      continue;
    }

    if (ch === ')') {
      if (openParens <= 0) {
        return { ok: false, error: 'Unmatched closing bracket' };
      }
      const prev = tokens[tokens.length - 1];
      if (!prev || prev.type === 'lparen' || prev.type === 'op') {
        return { ok: false, error: 'Incomplete bracket expression' };
      }
      openParens -= 1;
      tokens.push({ type: 'rparen' });
      i += 1;
      continue;
    }

    if (ch === '%') {
      const prev = tokens[tokens.length - 1];
      if (!prev || prev.type === 'op' || prev.type === 'lparen') {
        return { ok: false, error: 'Invalid % placement' };
      }
      tokens.push({ type: 'percent' });
      i += 1;
      continue;
    }

    if (ch === '+' || ch === '-' || ch === '*' || ch === '/') {
      const prev = tokens[tokens.length - 1];
      if (prev && prev.type === 'op') {
        return { ok: false, error: 'Invalid consecutive operators' };
      }
      if (!prev || prev.type === 'lparen') {
        if (ch === '*' || ch === '/') {
          return { ok: false, error: 'Invalid leading operator' };
        }
      }
      tokens.push({ type: 'op', value: ch });
      i += 1;
      continue;
    }

    return { ok: false, error: 'Unsupported character in expression' };
  }

  if (openParens !== 0) {
    return { ok: false, error: 'Unclosed bracket "("' };
  }

  const last = tokens[tokens.length - 1];
  if (!last || last.type === 'op' || last.type === 'lparen') {
    return { ok: false, error: 'Incomplete expression' };
  }

  return { ok: true, tokens };
}

export function isIncompleteCalculatorExpression(expr: string): boolean {
  const clean = normalizeCalcInput(expr);
  if (!clean) return false;
  const tokRes = tokenizeExpression(clean);
  if (tokRes.ok) return false;
  return (
    tokRes.error === 'Incomplete expression' ||
    tokRes.error === 'Incomplete bracket expression' ||
    tokRes.error === 'Unclosed bracket "("'
  );
}

export type CalculatorLivePreviewResult =
  | { ok: true; value: number; formatted: string; isExact: boolean }
  | { ok: false; kind: 'empty' | 'incomplete' | 'error'; error?: string };

export function evaluateCalculatorLivePreview(expr: string): CalculatorLivePreviewResult {
  const clean = normalizeCalcInput(expr);
  if (!clean) {
    return { ok: false, kind: 'empty' };
  }

  let candidate = clean;
  let stripped = false;

  while (candidate.length > 0) {
    const res = evaluateCalculatorExpression(candidate);
    if (res.ok) {
      return {
        ok: true,
        value: res.value,
        formatted: res.formatted,
        isExact: !stripped,
      };
    }

    // Stop immediately on complete-expression math errors (e.g. divide by zero, overflow)
    if (!isIncompleteCalculatorExpression(candidate)) {
      return { ok: false, kind: 'error', error: res.error };
    }

    candidate = candidate.slice(0, -1);
    stripped = true;
  }

  return { ok: false, kind: 'incomplete' };
}

interface TermResult {
  value: number;
  isPercentTerm: boolean;
}

export function evaluateCalculatorExpression(expr: string): CalculatorEvalResult {
  const tokRes = tokenizeExpression(expr);
  if (!tokRes.ok) {
    return { ok: false, error: tokRes.error };
  }

  const tokens = tokRes.tokens;
  let pos = 0;

  const peek = (): CalcToken | undefined => tokens[pos];
  const consume = (): CalcToken => {
    const t = tokens[pos];
    pos += 1;
    return t;
  };

  const parseExpression = (): number => {
    let left = parseTerm().value;
    while (true) {
      const next = peek();
      if (next?.type === 'op' && (next.value === '+' || next.value === '-')) {
        consume();
        const right = parseTerm();
        // Shopkeeper / POS percentage behavior:
        // "1000 - 15%" => 1000 - (1000 * 0.15) = 850
        // "1000 + 10%" => 1000 + (1000 * 0.10) = 1100
        const delta = right.isPercentTerm ? cleanFloatPrecision(left * right.value) : right.value;
        left = cleanFloatPrecision(next.value === '+' ? left + delta : left - delta);
        if (!Number.isFinite(left) || Math.abs(left) > MAX_MAGNITUDE) {
          throw new Error('Number too large');
        }
      } else {
        break;
      }
    }
    return left;
  };

  const parseTerm = (): TermResult => {
    const first = parseUnary();
    let left = first.value;
    let isPercentTerm = first.isPercentTerm;

    while (true) {
      const next = peek();
      if (next?.type === 'op' && (next.value === '*' || next.value === '/')) {
        consume();
        isPercentTerm = false;
        const right = parseUnary().value;
        if (next.value === '/') {
          if (right === 0) {
            throw new Error('Cannot divide by zero');
          }
          left = cleanFloatPrecision(left / right);
        } else {
          left = cleanFloatPrecision(left * right);
        }
        if (!Number.isFinite(left) || Math.abs(left) > MAX_MAGNITUDE) {
          throw new Error('Number too large');
        }
      } else {
        break;
      }
    }
    return { value: left, isPercentTerm };
  };

  const parseUnary = (): TermResult => {
    const next = peek();
    if (next?.type === 'op' && (next.value === '+' || next.value === '-')) {
      consume();
      const inner = parseUnary();
      return {
        value: next.value === '-' ? -inner.value : inner.value,
        isPercentTerm: inner.isPercentTerm,
      };
    }
    return parsePostfix();
  };

  const parsePostfix = (): TermResult => {
    let val = parsePrimary();
    let isPercentTerm = false;
    while (peek()?.type === 'percent') {
      consume();
      val = cleanFloatPrecision(val / 100);
      isPercentTerm = true;
    }
    return { value: val, isPercentTerm };
  };

  const parsePrimary = (): number => {
    const tok = consume();
    if (!tok) {
      throw new Error('Incomplete expression');
    }
    if (tok.type === 'number') {
      return tok.value;
    }
    if (tok.type === 'lparen') {
      const inner = parseExpression();
      const closing = consume();
      if (!closing || closing.type !== 'rparen') {
        throw new Error('Unclosed bracket "("');
      }
      return inner;
    }
    throw new Error('Invalid expression syntax');
  };

  try {
    const rawValue = parseExpression();
    if (pos < tokens.length) {
      return { ok: false, error: 'Invalid expression syntax' };
    }
    if (!Number.isFinite(rawValue) || Math.abs(rawValue) > MAX_MAGNITUDE) {
      return { ok: false, error: 'Result out of range' };
    }
    const cleanValue = cleanFloatPrecision(rawValue);
    return {
      ok: true,
      value: cleanValue,
      formatted: formatCalculatorNumber(cleanValue),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Invalid expression',
    };
  }
}

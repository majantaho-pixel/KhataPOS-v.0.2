import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { X, Delete } from 'lucide-react';
import { GlassCalculatorIcon } from './GlassCalculatorIcon';
import {
  evaluateCalculatorExpression,
  evaluateCalculatorLivePreview,
  formatCalculatorRawValue,
} from '../utils/calculatorParser';

interface PopupCalculatorModalProps {
  onClose: () => void;
}

const OPERATORS = new Set(['+', '−', '×', '÷', '-', '*', '/']);

export const PopupCalculatorModal: React.FC<PopupCalculatorModalProps> = ({ onClose }) => {
  const [expression, setExpression] = useState<string>('');
  const [lastExpression, setLastExpression] = useState<string>('');
  const [evaluatedResult, setEvaluatedResult] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const liveEval = useMemo(() => {
    if (!expression.trim() || evaluatedResult !== null) return null;
    return evaluateCalculatorLivePreview(expression);
  }, [expression, evaluatedResult]);

  const livePreview = liveEval?.ok ? liveEval.formatted : null;
  const liveError =
    liveEval && !liveEval.ok && liveEval.kind === 'error' ? (liveEval.error || 'Error') : null;

  const displayedResultText =
    evaluatedResult !== null
      ? evaluatedResult
      : livePreview !== null
        ? `= ${livePreview}`
        : liveError !== null
          ? 'Error'
          : '0';

  const resultFontSizeClass =
    displayedResultText.length > 15
      ? 'text-2xl sm:text-[1.75rem]'
      : displayedResultText.length > 11
        ? 'text-3xl sm:text-4xl'
        : 'text-4xl sm:text-[2.625rem]';

  const appendChar = useCallback(
    (ch: string) => {
      setErrorMsg(null);
      const isOp = OPERATORS.has(ch);

      if (evaluatedResult !== null) {
        setEvaluatedResult(null);
        setLastExpression('');
        if (isOp || ch === '%') {
          setExpression((prev) => `${prev.trim()}${ch}`);
        } else if (ch === '.') {
          setExpression('0.');
        } else {
          setExpression(ch);
        }
        return;
      }

      setExpression((prev) => {
        if (!prev) {
          if (ch === '×' || ch === '÷' || ch === '%' || ch === ')') return '';
          if (ch === '.') return '0.';
          return ch;
        }

        const last = prev.slice(-1);

        // Prevent duplicate decimal point in the same numeric segment
        if (ch === '.') {
          const segmentMatch = /(\d*\.?\d*)$/.exec(prev);
          if (segmentMatch && segmentMatch[1].includes('.')) {
            return prev;
          }
          if (last === '' || OPERATORS.has(last) || last === '(') {
            return `${prev}0.`;
          }
        }

        // Guard unmatched closing parenthesis
        if (ch === ')') {
          const openParens = (prev.match(/\(/g)?.length || 0) - (prev.match(/\)/g)?.length || 0);
          if (openParens <= 0) {
            return prev;
          }
        }

        // Prevent invalid operators right after '(' or when replacing a leading sign
        if ((ch === '×' || ch === '÷' || ch === '%' || ch === ')') && (last === '(' || OPERATORS.has(last))) {
          const prevBeforeLast = prev.slice(-2, -1);
          const isLeadingSign = prev.length === 1 && OPERATORS.has(last);
          if ((ch === '×' || ch === '÷') && OPERATORS.has(last) && !isLeadingSign && prevBeforeLast !== '(') {
            return `${prev.slice(0, -1)}${ch}`;
          }
          return prev;
        }

        if (isOp && OPERATORS.has(last)) {
          return `${prev.slice(0, -1)}${ch}`;
        }

        if ((isOp || ch === '%' || ch === ')') && last === '.') {
          return `${prev.slice(0, -1)}${ch}`;
        }

        return `${prev}${ch}`;
      });
    },
    [evaluatedResult]
  );

  const handleClear = useCallback(() => {
    setExpression('');
    setLastExpression('');
    setEvaluatedResult(null);
    setErrorMsg(null);
  }, []);

  const handleBackspace = useCallback(() => {
    setErrorMsg(null);
    setEvaluatedResult(null);
    setLastExpression('');
    setExpression((prev) => prev.slice(0, -1));
  }, []);

  const handleToggleSign = useCallback(() => {
    setErrorMsg(null);
    if (evaluatedResult !== null) {
      setEvaluatedResult(null);
      setLastExpression('');
      setExpression((prev) => {
        const num = Number(prev);
        if (!Number.isFinite(num) || num === 0) return prev;
        return formatCalculatorRawValue(-num);
      });
      return;
    }

    setExpression((prev) => {
      if (!prev) return '(-';
      const wrappedMatch = /\(-(\d*\.?\d*)\)$/.exec(prev);
      if (wrappedMatch) {
        return `${prev.slice(0, wrappedMatch.index)}${wrappedMatch[1]}`;
      }
      const leadingNegMatch = /^-(\d*\.?\d+)$/.exec(prev);
      if (leadingNegMatch) {
        return leadingNegMatch[1];
      }
      const numMatch = /(\d*\.?\d+)$/.exec(prev);
      if (numMatch) {
        return `${prev.slice(0, numMatch.index)}(-${numMatch[1]})`;
      }
      if (prev.endsWith('(-')) {
        return prev.slice(0, -2);
      }
      return `${prev}(-`;
    });
  }, [evaluatedResult]);

  const handleEquals = useCallback(() => {
    if (!expression.trim()) return;
    const res = evaluateCalculatorExpression(expression);
    if (res.ok) {
      setErrorMsg(null);
      setLastExpression(`${expression} =`);
      setEvaluatedResult(res.formatted);
      setExpression(formatCalculatorRawValue(res.value));
    } else {
      setErrorMsg(res.error);
    }
  }, [expression]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'Enter' || e.key === '=') {
        e.preventDefault();
        handleEquals();
        return;
      }
      if (e.key === 'Backspace') {
        e.preventDefault();
        handleBackspace();
        return;
      }
      if (e.key === 'Delete' || e.key.toLowerCase() === 'c') {
        e.preventDefault();
        handleClear();
        return;
      }
      if (/^[0-9.()%]$/.test(e.key)) {
        e.preventDefault();
        appendChar(e.key);
        return;
      }
      if (e.key === '+') {
        e.preventDefault();
        appendChar('+');
      } else if (e.key === '-') {
        e.preventDefault();
        appendChar('−');
      } else if (e.key === '*') {
        e.preventDefault();
        appendChar('×');
      } else if (e.key === '/') {
        e.preventDefault();
        appendChar('÷');
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [appendChar, handleBackspace, handleClear, handleEquals, onClose]);

  const handleSafeClose = () => {
    setExpression('');
    setLastExpression('');
    setEvaluatedResult(null);
    setErrorMsg(null);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/45 dark:bg-black/70 backdrop-blur-sm p-0 sm:p-4 no-print"
      onClick={handleSafeClose}
      role="dialog"
      aria-modal="true"
      aria-label="Quick Calculator"
    >
      <div
        className="w-full sm:max-w-[340px] khata-calc-glass rounded-t-3xl sm:rounded-3xl p-4 sm:p-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1.5 bg-slate-400/35 dark:bg-white/20 rounded-full mx-auto mb-2.5 sm:hidden" />

        <div className="flex items-center justify-between gap-2 mb-3">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-xl khata-badge-accent border flex items-center justify-center">
              <GlassCalculatorIcon className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-slate-100 leading-tight">
                Quick Calculator
              </h3>
              <p className="text-[10px] text-slate-600 dark:text-slate-400">
                Temporary scratchpad · Clears on close
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleSafeClose}
            aria-label="Close calculator"
            className="min-h-[38px] min-w-[38px] -mr-1 flex items-center justify-center rounded-full text-slate-600 dark:text-slate-300 hover:bg-black/5 dark:hover:bg-white/10 hover:text-slate-900 dark:hover:text-white transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Display Screen */}
        <div className="khata-calc-display-glass rounded-2xl p-3.5 mb-3.5 min-h-[108px] flex flex-col justify-between text-right">
          <div
            className="text-[15px] sm:text-base font-mono font-semibold text-slate-600 dark:text-slate-300 break-all leading-snug min-h-[24px] max-h-[84px] overflow-y-auto tabular-nums"
            data-testid="calc-expression-display"
          >
            {lastExpression || expression || '0'}
          </div>
          <div className="mt-1.5">
            <div
              className={`${resultFontSizeClass} font-extrabold tabular-nums tracking-tight leading-tight break-all max-w-full`}
              data-testid="calc-result-display"
            >
              {displayedResultText}
            </div>
            {(errorMsg || liveError) && (
              <div
                className="text-[11px] font-semibold text-rose-600 dark:text-rose-400 mt-1"
                data-testid="calc-error-display"
              >
                {errorMsg || liveError}
              </div>
            )}
          </div>
        </div>

        {/* One-handed 4-column keypad */}
        <div className="grid grid-cols-4 gap-2.5 select-none">
          <button
            type="button"
            onClick={handleClear}
            className="min-h-[48px] rounded-2xl khata-calc-key-clear font-bold text-sm active:scale-[0.97]"
          >
            AC
          </button>
          <button
            type="button"
            onClick={() => appendChar('(')}
            className="min-h-[48px] rounded-2xl khata-calc-key-fn font-bold text-sm active:scale-[0.97]"
          >
            (
          </button>
          <button
            type="button"
            onClick={() => appendChar(')')}
            className="min-h-[48px] rounded-2xl khata-calc-key-fn font-bold text-sm active:scale-[0.97]"
          >
            )
          </button>
          <button
            type="button"
            onClick={handleBackspace}
            aria-label="Backspace"
            className="min-h-[48px] rounded-2xl khata-calc-key-fn font-bold text-sm flex items-center justify-center active:scale-[0.97]"
          >
            <Delete className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={handleToggleSign}
            className="min-h-[48px] rounded-2xl khata-calc-key-fn font-bold text-sm active:scale-[0.97]"
          >
            +/−
          </button>
          <button
            type="button"
            onClick={() => appendChar('%')}
            className="min-h-[48px] rounded-2xl khata-calc-key-op font-extrabold text-base active:scale-[0.97]"
          >
            %
          </button>
          <button
            type="button"
            onClick={() => appendChar('÷')}
            className="min-h-[48px] rounded-2xl khata-calc-key-op font-extrabold text-base active:scale-[0.97]"
          >
            ÷
          </button>
          <button
            type="button"
            onClick={() => appendChar('×')}
            className="min-h-[48px] rounded-2xl khata-calc-key-op font-extrabold text-base active:scale-[0.97]"
          >
            ×
          </button>

          {['7', '8', '9'].map((digit) => (
            <button
              key={digit}
              type="button"
              onClick={() => appendChar(digit)}
              className="min-h-[48px] rounded-2xl khata-calc-key-num font-bold text-xl sm:text-[1.375rem] tabular-nums active:scale-[0.97]"
            >
              {digit}
            </button>
          ))}
          <button
            type="button"
            onClick={() => appendChar('−')}
            className="min-h-[48px] rounded-2xl khata-calc-key-op font-extrabold text-base active:scale-[0.97]"
          >
            −
          </button>

          {['4', '5', '6'].map((digit) => (
            <button
              key={digit}
              type="button"
              onClick={() => appendChar(digit)}
              className="min-h-[48px] rounded-2xl khata-calc-key-num font-bold text-xl sm:text-[1.375rem] tabular-nums active:scale-[0.97]"
            >
              {digit}
            </button>
          ))}
          <button
            type="button"
            onClick={() => appendChar('+')}
            className="min-h-[48px] rounded-2xl khata-calc-key-op font-extrabold text-base active:scale-[0.97]"
          >
            +
          </button>

          {['1', '2', '3'].map((digit) => (
            <button
              key={digit}
              type="button"
              onClick={() => appendChar(digit)}
              className="min-h-[48px] rounded-2xl khata-calc-key-num font-bold text-xl sm:text-[1.375rem] tabular-nums active:scale-[0.97]"
            >
              {digit}
            </button>
          ))}
          <button
            type="button"
            onClick={handleEquals}
            className="row-span-2 rounded-2xl khata-calc-key-eq font-extrabold text-xl active:scale-[0.97]"
          >
            =
          </button>

          <button
            type="button"
            onClick={() => appendChar('0')}
            className="col-span-2 min-h-[48px] rounded-2xl khata-calc-key-num font-bold text-xl sm:text-[1.375rem] tabular-nums active:scale-[0.97]"
          >
            0
          </button>
          <button
            type="button"
            onClick={() => appendChar('.')}
            className="min-h-[48px] rounded-2xl khata-calc-key-num font-bold text-lg tabular-nums active:scale-[0.97]"
          >
            .
          </button>
        </div>
      </div>
    </div>
  );
};

import React from 'react';
import {
  Bold,
  Indent,
  Italic,
  List,
  ListOrdered,
  Maximize2,
  Minus,
  MoreHorizontal,
  Outdent,
  PaintBucket,
  Quote,
  Redo2,
  Smile,
  Type,
  Underline,
  Undo2,
} from 'lucide-react';

export type NovelContentSettings = {
  blockFormat: 'p' | 'h1' | 'h2' | 'h3' | 'blockquote';
  paragraphSpacing: 'tight' | 'default' | 'relaxed';
  letterSpacing: 'default' | 'loose' | 'wide';
  defaultFontSize: '12' | '14' | '16' | '18' | '20' | '24';
  defaultFontName: 'sans' | 'serif' | 'mono' | 'sc';
  lineHeight: '1.2' | '1.4' | '1.5' | '1.8' | '2';
  textAlign: 'left' | 'center' | 'right' | 'justify';
};

export const defaultNovelContentSettings: NovelContentSettings = {
  blockFormat: 'p',
  paragraphSpacing: 'default',
  letterSpacing: 'default',
  defaultFontSize: '14',
  defaultFontName: 'sans',
  lineHeight: '1.5',
  textAlign: 'left',
};

const FONT_SIZE_MAP: Record<NovelContentSettings['defaultFontSize'], string> = {
  '12': '2',
  '14': '3',
  '16': '4',
  '18': '5',
  '20': '6',
  '24': '7',
};

function execCommand(cmd: string, value?: string) {
  try {
    document.execCommand('styleWithCSS', false, 'true');
    document.execCommand(cmd, false, value);
  } catch {
    /* 无可编辑区时忽略 */
  }
}

const toolbarBtn =
  'p-0.5 rounded text-slate-500 hover:bg-slate-200 active:bg-slate-300 flex-shrink-0';
const selectSm =
  'text-[9px] font-bold text-slate-600 bg-white border border-slate-200 rounded px-0.5 py-0.5 max-w-[86px]';

type Props = {
  initialHtml: string;
  onHtmlChange: (html: string) => void;
  settings: NovelContentSettings;
  onSettingsChange: (s: NovelContentSettings) => void;
  className?: string;
};

export function NovelContentEditor({
  initialHtml,
  onHtmlChange,
  settings,
  onSettingsChange,
  className = '',
}: Props) {
  const edRef = React.useRef<HTMLDivElement | null>(null);
  const [fullscreen, setFullscreen] = React.useState(false);
  const [showEmoji, setShowEmoji] = React.useState(false);
  /** 仅记录首次传入的 HTML，避免随父级 state 每帧回灌 innerHTML 与浏览器序列化差异形成更新循环、导致白屏闪动 */
  const initialHtmlOnMount = React.useRef(initialHtml);

  const sync = React.useCallback(() => {
    if (edRef.current) onHtmlChange(edRef.current.innerHTML);
  }, [onHtmlChange]);

  const closeFullscreen = React.useCallback(() => {
    sync();
    setFullscreen(false);
  }, [sync]);

  const openFullscreen = React.useCallback(() => {
    sync();
    setShowEmoji(false);
    setFullscreen(true);
  }, [sync]);

  React.useEffect(() => {
    if (!fullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeFullscreen();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fullscreen, closeFullscreen]);

  React.useLayoutEffect(() => {
    const el = edRef.current;
    if (!el) return;
    const raw = initialHtmlOnMount.current;
    const next = (raw || '').trim() ? String(raw) : '<p><br></p>';
    el.innerHTML = next;
  }, []);

  const withPreservedSelection = (fn: () => void) => (e: React.MouseEvent) => {
    e.preventDefault();
    edRef.current?.focus();
    fn();
    requestAnimationFrame(() => sync());
  };

  const applyBlock = (tag: 'p' | 'h1' | 'h2' | 'h3' | 'blockquote') => {
    edRef.current?.focus();
    const map: Record<typeof tag, string> = {
      p: 'p',
      h1: 'h1',
      h2: 'h2',
      h3: 'h3',
      blockquote: 'blockquote',
    };
    execCommand('formatBlock', map[tag]);
    onSettingsChange({ ...settings, blockFormat: tag });
  };

  const applyFontSize = (key: NovelContentSettings['defaultFontSize']) => {
    edRef.current?.focus();
    execCommand('fontSize', FONT_SIZE_MAP[key]);
    onSettingsChange({ ...settings, defaultFontSize: key });
  };

  const applyFontName = (name: NovelContentSettings['defaultFontName']) => {
    edRef.current?.focus();
    const map: Record<typeof name, string> = {
      sans: 'sans-serif',
      serif: 'serif',
      mono: 'monospace',
      sc: 'PingFang SC, Microsoft YaHei, sans-serif',
    };
    execCommand('fontName', map[name]);
    onSettingsChange({ ...settings, defaultFontName: name });
  };

  const applyAlign = (a: NovelContentSettings['textAlign']) => {
    edRef.current?.focus();
    if (a === 'left') execCommand('justifyLeft');
    else if (a === 'center') execCommand('justifyCenter');
    else if (a === 'right') execCommand('justifyRight');
    else execCommand('justifyFull');
    onSettingsChange({ ...settings, textAlign: a });
  };

  const pSpacingClass = (() => {
    if (settings.paragraphSpacing === 'tight') return '[&_p]:mb-0.5 [&_h1]:mb-0.5 [&_h2]:mb-0.5 [&_h3]:mb-0.5';
    if (settings.paragraphSpacing === 'relaxed') return '[&_p]:mb-2 [&_h1]:mb-2 [&_h2]:mb-2 [&_h3]:mb-2';
    return '[&_p]:mb-1.5 [&_h1]:mb-1.5 [&_h2]:mb-1.5 [&_h3]:mb-1.5';
  })();

  const letterClass =
    settings.letterSpacing === 'loose'
      ? 'tracking-wide'
      : settings.letterSpacing === 'wide'
        ? 'tracking-wider'
        : 'tracking-normal';

  const fontStack =
    settings.defaultFontName === 'serif'
      ? 'ui-serif, Georgia, "Songti SC", serif'
      : settings.defaultFontName === 'mono'
        ? 'ui-monospace, SFMono-Regular, Menlo, monospace'
        : 'system-ui, "PingFang SC", "Microsoft YaHei", sans-serif';

  const toolScrollClass = fullscreen ? 'max-h-[min(36vh,320px)] overflow-y-auto' : '';

  const toolRows = (
    <div className={`shrink-0 space-y-0.5 border-b border-slate-200 bg-slate-50 p-0.5 ${toolScrollClass}`}>
      <div className="flex flex-wrap items-center gap-0.5">
        <select
          value={settings.blockFormat}
          onChange={(e) => applyBlock(e.target.value as NovelContentSettings['blockFormat'])}
          className={selectSm}
        >
          <option value="p">正文</option>
          <option value="h1">标题1</option>
          <option value="h2">标题2</option>
          <option value="h3">标题3</option>
          <option value="blockquote">引用</option>
        </select>
        <button
          type="button"
          className={toolbarBtn}
          title="引用"
          onMouseDown={withPreservedSelection(() => applyBlock('blockquote'))}
        >
          <Quote size={12} />
        </button>
        <select
          value={settings.paragraphSpacing}
          onChange={(e) =>
            onSettingsChange({
              ...settings,
              paragraphSpacing: e.target.value as NovelContentSettings['paragraphSpacing'],
            })
          }
          className={selectSm}
        >
          <option value="tight">紧段落距</option>
          <option value="default">默认段距</option>
          <option value="relaxed">松段落距</option>
        </select>
      </div>

      <div className="flex flex-wrap items-center gap-0.5">
        <select
          value={settings.letterSpacing}
          onChange={(e) =>
            onSettingsChange({
              ...settings,
              letterSpacing: e.target.value as NovelContentSettings['letterSpacing'],
            })
          }
          className={selectSm}
        >
          <option value="default">默认字距</option>
          <option value="loose">较宽</option>
          <option value="wide">更宽</option>
        </select>
        <button type="button" className={toolbarBtn} title="加粗" onMouseDown={withPreservedSelection(() => execCommand('bold'))}>
          <Bold size={12} />
        </button>
        <button
          type="button"
          className={toolbarBtn}
          title="下划线"
          onMouseDown={withPreservedSelection(() => execCommand('underline'))}
        >
          <Underline size={12} />
        </button>
        <button type="button" className={toolbarBtn} title="斜体" onMouseDown={withPreservedSelection(() => execCommand('italic'))}>
          <Italic size={12} />
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-0.5">
        <button type="button" className={toolbarBtn} title="更多" onMouseDown={withPreservedSelection(() => {})}>
          <MoreHorizontal size={12} />
        </button>
        <span className="inline-flex items-center gap-0.5">
          <Type size={11} className="text-slate-400" />
          <input
            type="color"
            className="h-4 w-5 cursor-pointer rounded border-0 p-0"
            title="文字色"
            defaultValue="#111827"
            onMouseDown={(e) => e.stopPropagation()}
            onChange={(e) => {
              edRef.current?.focus();
              execCommand('foreColor', e.target.value);
              sync();
            }}
          />
        </span>
        <span className="inline-flex items-center gap-0.5" title="背景/高亮">
          <PaintBucket size={11} className="text-slate-400" />
          <input
            type="color"
            className="h-4 w-5 cursor-pointer rounded border-0 p-0"
            title="背景色"
            defaultValue="#ffff00"
            onMouseDown={(e) => e.stopPropagation()}
            onChange={(e) => {
              edRef.current?.focus();
              execCommand('backColor', e.target.value);
              sync();
            }}
          />
        </span>
        <select
          value={settings.defaultFontSize}
          onChange={(e) => applyFontSize(e.target.value as NovelContentSettings['defaultFontSize'])}
          className={selectSm}
        >
          <option value="12">12px</option>
          <option value="14">14px</option>
          <option value="16">16px</option>
          <option value="18">18px</option>
          <option value="20">20px</option>
          <option value="24">24px</option>
        </select>
      </div>

      <div className="flex flex-wrap items-center gap-0.5">
        <select
          value={settings.defaultFontName}
          onChange={(e) => applyFontName(e.target.value as NovelContentSettings['defaultFontName'])}
          className={selectSm}
        >
          <option value="sans">默认无衬线</option>
          <option value="serif">宋体/衬线</option>
          <option value="mono">等宽</option>
          <option value="sc">黑体-简</option>
        </select>
        <select
          value={settings.lineHeight}
          onChange={(e) =>
            onSettingsChange({ ...settings, lineHeight: e.target.value as NovelContentSettings['lineHeight'] })
          }
          className={selectSm}
        >
          <option value="1.2">行高 1.2</option>
          <option value="1.4">行高 1.4</option>
          <option value="1.5">行高 1.5</option>
          <option value="1.8">行高 1.8</option>
          <option value="2">行高 2.0</option>
        </select>
        <button
          type="button"
          className={toolbarBtn}
          title="无序列表"
          onMouseDown={withPreservedSelection(() => execCommand('insertUnorderedList'))}
        >
          <List size={12} />
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-0.5">
        <button
          type="button"
          className={toolbarBtn}
          title="减少缩进"
          onMouseDown={withPreservedSelection(() => execCommand('outdent'))}
        >
          <Outdent size={12} />
        </button>
        <button
          type="button"
          className={toolbarBtn}
          title="项目符号"
          onMouseDown={withPreservedSelection(() => execCommand('insertUnorderedList'))}
        >
          <List size={12} className="opacity-70" />
        </button>
        <select
          value={settings.textAlign}
          onChange={(e) => applyAlign(e.target.value as NovelContentSettings['textAlign'])}
          className={selectSm}
        >
          <option value="left">左对齐</option>
          <option value="center">居中</option>
          <option value="right">右对齐</option>
          <option value="justify">两端</option>
        </select>
        <button
          type="button"
          className={toolbarBtn}
          title="有序列表"
          onMouseDown={withPreservedSelection(() => execCommand('insertOrderedList'))}
        >
          <ListOrdered size={12} />
        </button>
        <div className="relative">
          <button
            type="button"
            className={toolbarBtn}
            title="表情"
            onMouseDown={(e) => {
              e.preventDefault();
              setShowEmoji((v) => !v);
            }}
          >
            <Smile size={12} />
          </button>
          {showEmoji && (
            <div className="absolute right-0 top-full z-20 flex max-w-[140px] flex-wrap gap-0.5 rounded border border-slate-200 bg-white p-1 text-[10px] shadow">
              {['😀', '😂', '🥲', '❤', '👍', '✨', '🎉', '…'].map((c) => (
                <button
                  type="button"
                  key={c}
                  className="rounded px-0.5 hover:bg-slate-100"
                  onMouseDown={withPreservedSelection(() => {
                    execCommand('insertText', c);
                    setShowEmoji(false);
                  })}
                >
                  {c}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-0.5">
        <button
          type="button"
          className={toolbarBtn}
          title="分隔线"
          onMouseDown={withPreservedSelection(() => execCommand('insertHorizontalRule'))}
        >
          <Minus size={12} />
        </button>
        <button
          type="button"
          className={toolbarBtn}
          title="增加缩进"
          onMouseDown={withPreservedSelection(() => execCommand('indent'))}
        >
          <Indent size={12} />
        </button>
        <button type="button" className={toolbarBtn} title="撤销" onMouseDown={withPreservedSelection(() => execCommand('undo'))}>
          <Undo2 size={12} />
        </button>
        <button type="button" className={toolbarBtn} title="重做" onMouseDown={withPreservedSelection(() => execCommand('redo'))}>
          <Redo2 size={12} />
        </button>
        {fullscreen ? (
          <button
            type="button"
            className={toolbarBtn}
            title="退出全屏"
            onMouseDown={(e) => {
              e.preventDefault();
              closeFullscreen();
            }}
          >
            <span className="px-0.5 text-[8px] font-mono">✕</span>
          </button>
        ) : (
          <button
            type="button"
            className={toolbarBtn}
            title="全屏"
            onMouseDown={(e) => {
              e.preventDefault();
              openFullscreen();
            }}
          >
            <Maximize2 size={12} />
          </button>
        )}
      </div>
    </div>
  );

  const editorScrolled = fullscreen ? 'min-h-[min(48vh,420px)] max-h-[min(56vh,520px)]' : 'max-h-[min(220px,40vh)]';

  const editor = (
    <div className={`relative min-h-[120px] overflow-y-auto border-t border-slate-200 bg-white px-1.5 py-1.5 ${editorScrolled}`}>
      <div
        ref={edRef}
        contentEditable
        suppressContentEditableWarning
        onInput={sync}
        onBlur={sync}
        className={`min-h-[100px] w-full text-[12px] leading-[var(--nc-lh,1.5)] text-slate-800 outline-none ${pSpacingClass} ${letterClass}`}
        style={
          {
            fontFamily: fontStack,
            ['--nc-lh' as string]: settings.lineHeight,
            textAlign: settings.textAlign,
          } as React.CSSProperties
        }
      />
    </div>
  );

  const editorCard = (
    <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden rounded border border-slate-200 bg-slate-50/80 shadow-sm">
      {toolRows}
      {editor}
    </div>
  );

  return (
    <div
      className={
        fullscreen
          ? 'fixed inset-0 z-[100] flex flex-col bg-slate-900/50 p-3 backdrop-blur-[1px]'
          : `flex gap-1.5 ${className}`
      }
    >
      {fullscreen && (
        <div className="mx-auto flex w-full max-w-4xl items-center justify-between rounded-t-lg border border-b-0 border-slate-200 bg-white px-3 py-2 shadow-sm">
          <span className="text-xs font-bold text-slate-800">小说内容 · 全屏</span>
          <button
            type="button"
            className="rounded-md bg-slate-100 px-2.5 py-1 text-[10px] font-bold text-slate-600 hover:bg-slate-200"
            onClick={closeFullscreen}
          >
            关闭
          </button>
        </div>
      )}
      <div
        className={
          fullscreen
            ? 'mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col gap-1.5 overflow-hidden px-1 pb-2'
            : 'flex min-w-0 flex-1 gap-1.5'
        }
      >
        {!fullscreen && (
          <div className="flex w-3 shrink-0 justify-center pt-0.5">
            <span className="select-none text-center text-[10px] font-bold leading-tight text-slate-500 [writing-mode:vertical-rl] [text-orientation:upright]">
              小说内容
            </span>
          </div>
        )}
        {editorCard}
      </div>
    </div>
  );
}

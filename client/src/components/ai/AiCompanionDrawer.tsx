import React, { useEffect, useRef, useState } from 'react';
import { BookmarkPlus, ChevronDown, ChevronRight, Send, Sparkles, Square, X } from 'lucide-react';
import { api, getStoredPinToken } from '../../services/api';
import { useArchiveStore } from '../../stores/archiveStore';
import type { AiConfigItem } from '../../types';

interface ChatTurn {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  reasoning?: string;
  error?: string;
}

interface AiCompanionDrawerProps {
  open: boolean;
  onClose: () => void;
  bookId: string;
  bookTitle: string;
  chapterTitle: string;
  chapterIndex: number;
  locator: string;
  selectedText: string;
  surroundingContext: { before: string; paragraph: string; after: string; fullChapter: string };
  pendingPrompt?: string;
  onConsumePendingPrompt?: () => void;
}

const QUICK_COMMANDS = [
  { label: '释义', prompt: '请结合语境精准解释所选文本的含义与修辞。' },
  { label: '翻译', prompt: '请将所选内容自然地翻译为现代汉语（若原文为中文，请附简明英文对照）。' },
  { label: '章节总结', prompt: '请提炼当前阅读片段或章节的核心脉络与关键事件。' },
  { label: '人物梳理', prompt: '请梳理当前片段中出现的人物关系、立场与情绪变化。' },
  { label: '伏笔分析', prompt: '请分析这段文字可能埋下的叙事伏笔、意象呼应与隐喻线索。' },
];

export const AiCompanionDrawer: React.FC<AiCompanionDrawerProps> = ({
  open,
  onClose,
  bookId,
  bookTitle,
  chapterTitle,
  chapterIndex,
  locator,
  selectedText,
  surroundingContext,
  pendingPrompt,
  onConsumePendingPrompt,
}) => {
  const { notify, navigateToSettings } = useArchiveStore();
  const [configs, setConfigs] = useState<AiConfigItem[]>([]);
  const [selectedConfigId, setSelectedConfigId] = useState('');
  const [includeFullChapter, setIncludeFullChapter] = useState(false);
  const [input, setInput] = useState('');
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [collapsedReasoning, setCollapsedReasoning] = useState<Record<string, boolean>>({});
  const abortRef = useRef<AbortController | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    api
      .listAiConfigs()
      .then((list) => {
        setConfigs(list);
        if (!selectedConfigId && list.length > 0) {
          const def = list.find((c) => c.is_default) ?? list[0];
          setSelectedConfigId(def.id);
        }
      })
      .catch(() => setConfigs([]));
  }, [open, selectedConfigId]);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [turns]);

  const sendMessage = async (promptText: string) => {
    const q = promptText.trim();
    if (!q || streaming) return;

    if (configs.length === 0) {
      notify('error', '尚未配置 AI 模型，请先前往“我的 -> AI 伴读配置”添加 DeepSeek 或兼容接口');
      return;
    }

    const userTurn: ChatTurn = { id: `u-${Date.now()}`, role: 'user', content: q };
    const assistantId = `a-${Date.now()}`;
    const assistantTurn: ChatTurn = { id: assistantId, role: 'assistant', content: '', reasoning: '' };
    const nextTurns = [...turns, userTurn, assistantTurn];
    setTurns(nextTurns);
    setInput('');
    setStreaming(true);

    const ac = new AbortController();
    abortRef.current = ac;

    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      const pinToken = getStoredPinToken();
      if (pinToken) headers['x-archive-pin-token'] = pinToken;

      const resp = await fetch('/api/ai/chat', {
        method: 'POST',
        headers,
        signal: ac.signal,
        body: JSON.stringify({
          configId: selectedConfigId || undefined,
          messages: [...turns, userTurn].map((t) => ({ role: t.role, content: t.content })),
          context: {
            bookTitle,
            chapterTitle,
            selectedText,
            paragraph: surroundingContext.paragraph,
            surroundingBefore: surroundingContext.before,
            surroundingAfter: surroundingContext.after,
            includeFullChapter,
            fullChapterText: includeFullChapter ? surroundingContext.fullChapter : undefined,
          },
        }),
      });

      if (!resp.ok || !resp.body) {
        const errText = await resp.text();
        let msg = `请求失败 (HTTP ${resp.status})`;
        try {
          msg = JSON.parse(errText)?.error?.message || msg;
        } catch {
          /* ignore */
        }
        setTurns((prev) => prev.map((t) => (t.id === assistantId ? { ...t, error: msg } : t)));
        setStreaming(false);
        return;
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buf = '';
      let currentEvent = 'message';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() ?? '';

        for (const line of lines) {
          if (line.startsWith('event:')) {
            currentEvent = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            const raw = line.slice(5).trim();
            if (!raw) continue;
            try {
              const payload = JSON.parse(raw) as { text?: string; message?: string };
              if (currentEvent === 'reasoning' && payload.text) {
                setTurns((prev) =>
                  prev.map((t) =>
                    t.id === assistantId ? { ...t, reasoning: (t.reasoning || '') + payload.text } : t,
                  ),
                );
              } else if (currentEvent === 'content' && payload.text) {
                setTurns((prev) =>
                  prev.map((t) => (t.id === assistantId ? { ...t, content: t.content + payload.text } : t)),
                );
              } else if (currentEvent === 'error' && payload.message) {
                setTurns((prev) =>
                  prev.map((t) => (t.id === assistantId ? { ...t, error: payload.message } : t)),
                );
              }
            } catch {
              /* ignore */
            }
          }
        }
      }
    } catch (e) {
      if ((e as Error).name !== 'AbortError') {
        setTurns((prev) =>
          prev.map((t) =>
            t.id === assistantId ? { ...t, error: e instanceof Error ? e.message : '流式请求异常' } : t,
          ),
        );
      }
    } finally {
      abortRef.current = null;
      setStreaming(false);
    }
  };

  useEffect(() => {
    if (open && pendingPrompt && configs.length > 0 && !streaming) {
      const p = pendingPrompt;
      onConsumePendingPrompt?.();
      void sendMessage(p);
    }
  }, [open, pendingPrompt, configs.length]);

  const saveAsNote = async (turn: ChatTurn) => {
    try {
      await api.createNote({
        bookId,
        source: 'ai',
        title: `AI 伴读 · ${chapterTitle || bookTitle}`,
        content: turn.content,
        locator,
        chapterIndex,
        excerpt: selectedText || surroundingContext.paragraph.slice(0, 220),
      });
      notify('success', '已保存为读书笔记');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '保存笔记失败');
    }
  };

  if (!open) return null;

  return (
    <aside
      className="fixed top-0 right-0 bottom-0 w-full sm:w-[420px] z-50 bg-[#121112] border-l border-[var(--gold-primary)]/35 flex flex-col shadow-2xl"
      style={{ paddingTop: 'var(--ma-fs-top, 0px)' }}
    >
      <div className="px-4 py-3.5 border-b border-[var(--border-subtle)] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-[var(--gold-primary)]" />
          <div>
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">AI 伴读 · DeepSeek</h3>
            <p className="text-[11px] text-[var(--text-secondary)] truncate max-w-[260px]">{bookTitle}</p>
          </div>
        </div>
        <button type="button" onClick={onClose} className="p-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer">
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Config Selector & Context Control */}
      <div className="px-4 py-2.5 border-b border-[var(--border-subtle)] bg-[#0B0B0C]/60 space-y-2">
        {configs.length === 0 ? (
          <div className="flex items-center justify-between text-xs text-amber-300/90">
            <span>尚未配置 AI API Key</span>
            <button
              type="button"
              onClick={() => {
                onClose();
                navigateToSettings('ai-config');
              }}
              className="underline text-[var(--gold-highlight)] cursor-pointer"
            >
              前往配置
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <select
              value={selectedConfigId}
              onChange={(e) => setSelectedConfigId(e.target.value)}
              className="flex-1 px-2.5 py-1.5 bg-[var(--bg-secondary)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
            >
              {configs.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.model})
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setTurns([])}
              className="px-2 py-1.5 text-[11px] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              新对话
            </button>
          </div>
        )}

        <label className="flex items-center justify-between text-[11px] text-[var(--text-secondary)] cursor-pointer">
          <span className="inline-flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={includeFullChapter}
              onChange={(e) => setIncludeFullChapter(e.target.checked)}
              className="accent-[var(--gold-primary)]"
            />
            附带整章上下文
          </span>
          <span className="font-mono-archive text-[10px]">
            {includeFullChapter ? 'FULL CHAPTER' : '省 TOKEN (±500字)'}
          </span>
        </label>

        {selectedText && (
          <div className="px-2.5 py-1.5 bg-[#181717] border-l-2 border-[var(--gold-primary)] text-[11px] text-[var(--text-secondary)] line-clamp-2">
            选段：{selectedText}
          </div>
        )}
      </div>

      {/* Quick Prompts */}
      <div className="px-4 py-2 border-b border-[var(--border-subtle)] flex flex-wrap gap-1.5">
        {QUICK_COMMANDS.map((cmd) => (
          <button
            key={cmd.label}
            type="button"
            disabled={streaming}
            onClick={() => void sendMessage(cmd.prompt)}
            className="px-2.5 py-1 text-[11px] border border-[var(--border-subtle)] bg-[#181717] hover:border-[var(--gold-primary)] text-[var(--text-primary)] disabled:opacity-50 cursor-pointer"
          >
            {cmd.label}
          </button>
        ))}
      </div>

      {/* Conversation */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {turns.length === 0 && (
          <div className="text-center py-12 text-xs text-[var(--text-secondary)] space-y-2">
            <p>划选正文或点击上方快捷指令，即可开始伴读对话。</p>
            <p className="text-[11px] text-[var(--text-secondary)]/75">
              支持 DeepSeek Reasoner 的 <code className="text-[var(--gold-primary)]">reasoning_content</code> 深度思考折叠展示。
            </p>
          </div>
        )}

        {turns.map((turn) => {
          const isCollapsed = collapsedReasoning[turn.id] ?? false;
          return (
            <div key={turn.id} className={turn.role === 'user' ? 'flex justify-end' : 'space-y-2'}>
              {turn.role === 'user' ? (
                <div className="max-w-[85%] px-3.5 py-2.5 bg-[var(--gold-primary)]/15 border border-[var(--gold-primary)]/40 text-xs text-[var(--text-primary)] whitespace-pre-wrap">
                  {turn.content}
                </div>
              ) : (
                <div className="bg-[var(--bg-secondary)] border border-[var(--border-subtle)] p-3.5 space-y-2.5">
                  {turn.reasoning && (
                    <div className="border border-[var(--border-subtle)] bg-[#0B0B0C]/70">
                      <button
                        type="button"
                        onClick={() => setCollapsedReasoning((m) => ({ ...m, [turn.id]: !isCollapsed }))}
                        className="w-full flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] text-[var(--gold-primary)] hover:bg-white/5 cursor-pointer"
                      >
                        {isCollapsed ? <ChevronRight className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                        深度思考
                      </button>
                      {!isCollapsed && (
                        <div className="px-3 pb-2.5 text-[11px] text-[var(--text-secondary)] whitespace-pre-wrap leading-relaxed border-t border-[var(--border-subtle)] pt-2">
                          {turn.reasoning}
                        </div>
                      )}
                    </div>
                  )}

                  {turn.error ? (
                    <p className="text-xs text-red-400 whitespace-pre-wrap">{turn.error}</p>
                  ) : (
                    <div className="text-xs text-[var(--text-primary)] whitespace-pre-wrap leading-relaxed">
                      {turn.content || (streaming ? '思考与生成中...' : '')}
                    </div>
                  )}

                  {turn.content && !streaming && (
                    <div className="pt-2 border-t border-[var(--border-subtle)] flex justify-end">
                      <button
                        type="button"
                        onClick={() => void saveAsNote(turn)}
                        className="inline-flex items-center gap-1 text-[11px] text-[var(--gold-primary)] hover:text-[var(--gold-highlight)] cursor-pointer"
                      >
                        <BookmarkPlus className="w-3.5 h-3.5" />
                        保存为读书笔记
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
        <div ref={scrollEndRef} />
      </div>

      {/* Input */}
      <div className="p-3 border-t border-[var(--border-subtle)] bg-[#0B0B0C]">
        <textarea
          rows={3}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              e.preventDefault();
              void sendMessage(input);
            }
          }}
          placeholder="输入问题，Ctrl + Enter 发送..."
          className="w-full p-2.5 bg-[var(--bg-secondary)] border border-[var(--border-subtle)] focus:border-[var(--gold-primary)] text-xs text-[var(--text-primary)] focus:outline-none resize-none"
        />
        <div className="flex items-center justify-between mt-2">
          <span className="text-[10px] font-mono-archive text-[var(--text-secondary)]">CTRL + ENTER</span>
          {streaming ? (
            <button
              type="button"
              onClick={() => abortRef.current?.abort()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs bg-red-500/20 border border-red-500/50 text-red-300 cursor-pointer"
            >
              <Square className="w-3 h-3" />
              中止生成
            </button>
          ) : (
            <button
              type="button"
              disabled={!input.trim()}
              onClick={() => void sendMessage(input)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs bg-[var(--gold-primary)] text-[#0B0B0C] hover:bg-[var(--gold-highlight)] font-medium disabled:opacity-40 cursor-pointer"
            >
              <Send className="w-3 h-3" />
              发送
            </button>
          )}
        </div>
      </div>
    </aside>
  );
};

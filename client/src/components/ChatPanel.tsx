import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertCircle, MessageCircle, Send } from 'lucide-react';
import { useI18n } from '../i18n/I18nContext';
import type { ChatMessage } from '../types';
import { formatClock } from '../lib/format';

interface ChatPanelProps {
  messages: ChatMessage[];
  selfId: string;
  disabled: boolean;
  onSend: (text: string) => Promise<{ ok: boolean; code?: string }>;
}

const MAX_LENGTH = 500;

export function ChatPanel({ messages, selfId, disabled, onSend }: ChatPanelProps) {
  const { t, lang } = useI18n();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [messages.length]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (disabled || sending) return;
    const value = text.trim();
    if (!value) return;
    setSending(true);
    setError(null);
    const result = await onSend(value.slice(0, MAX_LENGTH));
    setSending(false);
    if (result.ok) {
      setText('');
    } else {
      setError(result.code === 'RATE_LIMITED' ? t('room.chat.rateLimited') : t('room.chat.failed'));
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div ref={listRef} className="scroll-slim min-h-[220px] flex-1 space-y-2.5 overflow-y-auto pe-1" data-testid="chat-messages">
        {messages.length === 0 ? (
          <div className="flex h-full min-h-[200px] flex-col items-center justify-center rounded-2xl border border-dashed border-white/10 px-4 py-8 text-center">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-white/[0.05] text-slate-300">
              <MessageCircle className="h-5 w-5" />
            </span>
            <p className="mt-2.5 text-sm text-slate-400">{t('room.chat.empty')}</p>
          </div>
        ) : (
          messages.map((message) => {
            const mine = message.participantId === selfId;
            return (
              <div
                key={message.id}
                className={`flex flex-col ${mine ? 'items-end' : 'items-start'}`}
                data-testid="chat-message"
                data-mine={mine ? 'true' : 'false'}
              >
                <div className="mb-0.5 flex items-center gap-1.5 px-1 text-[11px] text-slate-500">
                  <span className={`font-semibold ${mine ? 'text-violet-200' : 'text-slate-300'}`}>
                    {mine ? t('room.participants.you') : message.displayName}
                  </span>
                  <span className="mono">{formatClock(message.sentAt, lang)}</span>
                </div>
                <div
                  className={`max-w-[88%] whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2 text-sm leading-relaxed ${
                    mine
                      ? 'rounded-ee-md bg-gradient-to-br from-violet-600/80 to-blue-600/70 text-white shadow-[0_10px_24px_-14px_rgba(124,58,237,0.95)]'
                      : 'rounded-es-md border border-white/[0.07] bg-white/[0.05] text-slate-100'
                  }`}
                >
                  {message.text}
                </div>
              </div>
            );
          })
        )}
        <div ref={endRef} />
      </div>

      <form onSubmit={handleSubmit} className="mt-3 border-t border-white/[0.07] pt-3">
        {error ? (
          <div className="mb-2 flex items-center gap-1.5 text-xs text-rose-300" role="alert">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            {error}
          </div>
        ) : null}
        <div className="flex items-center gap-2">
          <input
            className="input flex-1 py-2.5 text-sm"
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setError(null);
            }}
            placeholder={t('room.chat.placeholder')}
            maxLength={MAX_LENGTH}
            disabled={disabled}
            aria-label={t('room.chat.placeholder')}
            data-testid="chat-input"
            autoComplete="off"
          />
          <button
            type="submit"
            className="btn btn-primary h-[42px] w-[42px] shrink-0 !p-0"
            disabled={disabled || sending || text.trim().length === 0}
            aria-label={t('room.chat.send')}
            title={t('room.chat.send')}
            data-testid="chat-send"
          >
            <Send className="h-4 w-4 rtl:-scale-x-100" />
          </button>
        </div>
      </form>
    </div>
  );
}

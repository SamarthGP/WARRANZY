import { useEffect, useRef, useState } from 'react';
import {
  Bot,
  CheckCircle2,
  Loader2,
  MessageSquarePlus,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import { sendAgentChatMessage } from '../../services/agentApi';

const QUICK_PROMPTS = [
  'Which warranties are expiring soon?',
  'List my stored warranties',
  'How do I claim a warranty?',
  'Report an issue with Warranzy',
];

/**
 * Floating "Ask Warranzy AI" Support & Feedback assistant widget.
 * Helps users query their own saved bills/warranties, guides app workflows,
 * and logs complaints/improvement feedback directly to the backend store.
 */
export function WarranzyAssistantWidget({
  token,
  userEmail = '',
  warrantyCount = 0,
}) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [messages, setMessages] = useState(() => [
    {
      id: 'welcome',
      role: 'assistant',
      content:
        'Hi! Ask me about any of your stored bills or expiry dates, how to use Warranzy features, or tell me if anything in Warranzy is broken or frustrating so I can log it for our team.',
      complaint: null,
    },
  ]);

  const threadEndRef = useRef(null);

  useEffect(() => {
    if (open && threadEndRef.current) {
      threadEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [open, messages]);

  const sendMessage = async (rawText) => {
    const clean = String(rawText ?? input).trim();
    if (clean.length < 2 || busy) return;

    setError('');
    setInput('');

    const userMsg = {
      id: `u_${Date.now()}`,
      role: 'user',
      content: clean,
      complaint: null,
    };

    const historyPayload = messages
      .filter((m) => m.id !== 'welcome')
      .slice(-6)
      .map((m) => ({ role: m.role, content: m.content }));

    setMessages((prev) => [...prev, userMsg]);
    setBusy(true);

    try {
      const res = await sendAgentChatMessage(token, {
        message: clean,
        history: historyPayload,
        pageContext: 'dashboard',
      });

      setMessages((prev) => [
        ...prev,
        {
          id: `a_${Date.now()}`,
          role: 'assistant',
          content: res.reply,
          complaint: res.complaintLogged ? res.complaint : null,
        },
      ]);
    } catch (err) {
      setError(err.message || 'Unable to reach Warranzy AI assistant.');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    sendMessage();
  };

  return (
    <div className="assistant-dock">
      {open && (
        <section
          className="assistant-drawer"
          aria-label="Warranzy Support and Feedback AI Agent"
        >
          <header className="assistant-drawer__header">
            <div className="assistant-drawer__title">
              <div className="assistant-avatar">
                <Bot size={16} />
              </div>
              <div>
                <strong>Warranzy Support AI</strong>
                <span>
                  {warrantyCount} stored item{warrantyCount === 1 ? '' : 's'} ·{' '}
                  {userEmail}
                </span>
              </div>
            </div>
            <button
              type="button"
              className="btn-icon-action"
              onClick={() => setOpen(false)}
              aria-label="Close Warranzy AI assistant"
            >
              <X size={15} />
            </button>
          </header>

          <div className="assistant-quick-prompts">
            {QUICK_PROMPTS.map((prompt) => (
              <button
                key={prompt}
                type="button"
                className="assistant-chip"
                onClick={() => sendMessage(prompt)}
                disabled={busy}
              >
                <Sparkles size={11} />
                <span>{prompt}</span>
              </button>
            ))}
          </div>

          <div className="assistant-thread">
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`assistant-msg assistant-msg--${msg.role}`}
              >
                <div className="assistant-msg__bubble">{msg.content}</div>
                {msg.complaint && (
                  <div className="assistant-complaint-badge">
                    <CheckCircle2 size={12} />
                    <span>
                      Feedback logged for Warranzy team · #{msg.complaint.id} (
                      {msg.complaint.category})
                    </span>
                  </div>
                )}
              </div>
            ))}
            {busy && (
              <div className="assistant-msg assistant-msg--assistant">
                <div className="assistant-msg__bubble assistant-msg__bubble--loading">
                  <Loader2 className="spin" size={14} />
                  <span>Checking your warranties...</span>
                </div>
              </div>
            )}
            <div ref={threadEndRef} />
          </div>

          {error && (
            <p className="field-error assistant-error" role="alert">
              {error}
            </p>
          )}

          <form className="assistant-composer" onSubmit={handleSubmit}>
            <textarea
              rows="2"
              className="assistant-input"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  sendMessage();
                }
              }}
              placeholder="Ask about a bill, warranty expiry, or report an issue with Warranzy..."
              disabled={busy}
            />
            <button
              type="submit"
              className="btn-add-warranty assistant-send-btn"
              disabled={busy || input.trim().length < 2}
              aria-label="Send message to Warranzy AI"
            >
              {busy ? <Loader2 className="spin" size={15} /> : <Send size={15} />}
            </button>
          </form>
        </section>
      )}

      <button
        type="button"
        className="btn-ask-warranzy"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
      >
        <MessageSquarePlus size={17} />
        <span>{open ? 'Close Warranzy AI' : 'Ask Warranzy AI'}</span>
      </button>
    </div>
  );
}

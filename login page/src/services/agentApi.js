import { requestWarrantyApi } from './warrantyApi';

/**
 * Send a message to the Warranzy Support & Feedback AI Agent
 * scoped strictly to the authenticated user's stored warranties and feedback.
 */
export function sendAgentChatMessage(
  token,
  { message, history = [], pageContext = 'dashboard' }
) {
  return requestWarrantyApi('/api/agent/chat', {
    method: 'POST',
    token,
    body: { message, history, pageContext },
  });
}

import { API_BASE, requestWarrantyApi } from '../services/warrantyApi';

/**
 * Frontend API client for single-bill / per-warranty item actions
 * (read by ID, create, update, delete, and bill attachment view/download URLs).
 */
export function fetchWarrantyById(token, id) {
  return requestWarrantyApi(`/api/warranties/${encodeURIComponent(id)}`, {
    token,
  });
}

export function createWarranty(token, payload) {
  return requestWarrantyApi('/api/warranties', {
    method: 'POST',
    token,
    body: payload,
  });
}

export function updateWarranty(token, id, payload) {
  return requestWarrantyApi(`/api/warranties/${encodeURIComponent(id)}`, {
    method: 'PUT',
    token,
    body: payload,
  });
}

export function deleteWarranty(token, id) {
  return requestWarrantyApi(`/api/warranties/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    token,
  });
}

export function getReceiptUrl(id, token) {
  return `${API_BASE}/api/warranties/${encodeURIComponent(
    id
  )}/receipt?token=${encodeURIComponent(token)}`;
}

export function getReceiptDownloadUrl(id, token) {
  return `${API_BASE}/api/warranties/${encodeURIComponent(
    id
  )}/receipt?token=${encodeURIComponent(token)}&download=1`;
}

export function prepareWarrantyClaim(token, { warrantyId, issueDescription }) {
  return requestWarrantyApi('/api/claims/prepare', {
    method: 'POST',
    token,
    body: { warrantyId, issueDescription },
  });
}

export function sendWarrantyClaim(token, payload) {
  return requestWarrantyApi('/api/claims/send', {
    method: 'POST',
    token,
    body: payload,
  });
}

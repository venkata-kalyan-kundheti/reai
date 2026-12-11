import { request } from './http.js';

export async function fetchMe() {
  return request('/api/auth/me');
}

export async function registerAccount({ email, password, name }) {
  return request('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email, password, name }),
  });
}

export async function loginAccount({ email, password }) {
  return request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
}

export async function logoutAccount() {
  return request('/api/auth/logout', {
    method: 'POST',
  });
}

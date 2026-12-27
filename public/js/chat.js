// Room chat: history, live messages, replies, reactions, typing, read receipts, image/GIF links.
import { el, avatar, clock } from './api.js';

const EMOJI = ['❤️', '😂', '🔥', '👍', '😮', '😢', '🎉', '👏', '🍿', '😍', '🤯', '💀'];
const IMAGE_RE = /^https?:\/\/\S+\.(gif|png|jpe?g|webp)(\?\S*)?$/i;
const URL_RE = /(https?:\/\/[^\s<]+)/g;

export class Chat {
  constructor({ send, me, getMembers, canModerate }) {
    this.send = send;
    this.me = me;
    this.getMembers = getMembers || (() => []);
    this.canModerate = canModerate || (() => false);
    this.messages = [];
    this.byId = new Map();
    this.replyTo = null;
    this.typingUsers = new Map();
    this.lastTypingSent = 0;
    this.pending = new Map();

    this.listEl = document.getElementById('messages');
    this.input = document.getElementById('msgInput');
    this.sendBtn = document.getElementById('sendBtn');
    this.replyBanner = document.getElementById('replyBanner');
    this.typingEl = document.getElementById('typing');
    this.panel = document.getElementById('chatPanel');

    this._bind();
    this._emojiPicker();
    this._gifPicker();
  }

  _bind() {
    this.sendBtn.addEventListener('click', () => this.submit());
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        this.submit();
      }
    });
    this.input.addEventListener('input', () => {
      this.input.style.height = 'auto';
      this.input.style.height = Math.min(130, this.input.scrollHeight) + 'px';
      const now = Date.now();
      if (now - this.lastTypingSent > 1500) {
        this.lastTypingSent = now;
        this.send({ t: 'typing', on: true });
      }
      clearTimeout(this._typingOff);
      this._typingOff = setTimeout(() => this.send({ t: 'typing', on: false }), 1800);
    });
    this.panel.addEventListener('scroll', () => {
      const nearBottom = this.panel.scrollHeight - this.panel.scrollTop - this.panel.clientHeight < 120;
      this.stick = nearBottom;
    });
    this.stick = true;
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) this.markRead();
    });
  }

  _emojiPicker() {
    const btn = document.getElementById('emojiBtn');
    const pop = document.getElementById('emojiPop');
    const grid = document.getElementById('emojiGrid');
    grid.replaceChildren(
      ...EMOJI.map((e) =>
        el('button', {
          class: 'btn ghost small',
          type: 'button',
          text: e,
          style: { fontSize: '1.1rem', padding: '2px' },
          onclick: () => {
            this.input.value += e;
            pop.classList.add('hide');
            this.input.focus();
          },
        }),
      ),
    );
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      pop.classList.toggle('hide');
      document.getElementById('gifPop').classList.add('hide');
    });
    document.addEventListener('click', (e) => {
      if (!pop.contains(e.target) && e.target !== btn) pop.classList.add('hide');
    });
  }

  _gifPicker() {
    const btn = document.getElementById('gifBtn');
    const pop = document.getElementById('gifPop');
    const input = document.getElementById('gifUrl');
    const send = document.getElementById('gifSend');
    const doSend = () => {
      const url = input.value.trim();
      if (!/^https?:\/\//i.test(url)) return;
      this.sendMessage(url);
      input.value = '';
      pop.classList.add('hide');
    };
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      pop.classList.toggle('hide');
      document.getElementById('emojiPop').classList.add('hide');
      input.focus();
    });
    send.addEventListener('click', doSend);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') doSend();
    });
  }

  setMessages(list) {
    this.messages = list.slice();
    this.byId.clear();
    this.listEl.replaceChildren();
    for (const m of this.messages) {
      const node = this.renderMessage(m);
      this.byId.set(m.id, node);
      this.listEl.append(node);
    }
    this.scrollToBottom();
    this.markRead();
    this.updateSeen();
  }

  add(message) {
    if (this.byId.has(message.id)) return;
    this.messages.push(message);
    const node = this.renderMessage(message);
    this.byId.set(message.id, node);
    this.listEl.append(node);
    if (this.stick) this.scrollToBottom();
    else this.onUnread?.();
    this.markRead();
    this.updateSeen();
  }

  ack(cid, message) {
    this.pending.delete(cid);
    this.add(message);
  }

  markDeleted(id) {
    const msg = this.messages.find((m) => m.id === id);
    if (msg) msg.deleted = true;
    const node = this.byId.get(id);
    if (node) {
      node.classList.add('deleted');
      const body = node.querySelector('.body');
      if (body) body.textContent = 'This message was deleted';
      node.querySelector('.msg-actions')?.remove();
    }
  }

  applyReaction(payload) {
    const msg = this.messages.find((m) => m.id === payload.messageId);
    if (!msg) return;
    msg.reactions = payload.counts || {};
    const node = this.byId.get(payload.messageId);
    if (node) this.renderReactions(node, msg);
  }

  setRead(userId, ts) {
    const m = this.getMembers().find((x) => x.id === userId);
    if (m) m.lastRead = Math.max(m.lastRead || 0, ts);
    this.updateSeen();
  }

  updateSeen() {
    const own = [...this.messages].reverse().find((m) => m.userId === this.me.id && !m.deleted);
    if (!own) return;
    const node = this.byId.get(own.id);
    if (!node) return;
    const seen = this.getMembers().filter((m) => m.id !== this.me.id && (m.lastRead || 0) >= own.createdAt).length;
    let tag = node.querySelector('.seen');
    if (!tag) {
      tag = el('div', { class: 'seen' });
      const body = node.querySelector('.body');
      (body ? body.parentElement : node).append(tag);
    }
    tag.textContent = seen ? `Seen by ${seen}` : 'Sent';
  }

  setTyping(userId, username, on) {
    if (userId === this.me.id) return;
    if (on) this.typingUsers.set(userId, { username, until: Date.now() + 3500 });
    else this.typingUsers.delete(userId);
    this.renderTyping();
    clearTimeout(this._typingTimer);
    this._typingTimer = setTimeout(() => {
      const now = Date.now();
      for (const [id, v] of this.typingUsers) if (v.until < now) this.typingUsers.delete(id);
      this.renderTyping();
    }, 3600);
  }

  renderTyping() {
    const names = [...this.typingUsers.values()].map((v) => v.username);
    this.typingEl.textContent = names.length
      ? names.length === 1
        ? `${names[0]} is typing…`
        : `${names.slice(0, 2).join(', ')}${names.length > 2 ? ' and others' : ''} are typing…`
      : '';
  }

  markRead() {
    if (document.hidden) return;
    this.send({ t: 'read', ts: Date.now() });
  }

  scrollToBottom() {
    this.panel.scrollTop = this.panel.scrollHeight;
  }

  submit() {
    const body = this.input.value.trim();
    if (!body) return;
    this.sendMessage(body);
    this.input.value = '';
    this.input.style.height = 'auto';
    this.send({ t: 'typing', on: false });
    this.clearReply();
  }

  sendMessage(body) {
    const cid = 'c_' + Math.random().toString(36).slice(2);
    this.send({ t: 'chat', body, replyTo: this.replyTo, cid });
    this.pending.set(cid, true);
  }

  setReply(msg) {
    this.replyTo = msg.id;
    this.replyBanner.replaceChildren(
      el('span', { class: 'truncate', text: `Replying to ${msg.username}: ${msg.body.slice(0, 60)}` }),
      el('button', { class: 'btn link', text: '✕', onclick: () => this.clearReply() }),
    );
    this.replyBanner.classList.remove('hide');
    this.input.focus();
  }

  clearReply() {
    this.replyTo = null;
    this.replyBanner.classList.add('hide');
    this.replyBanner.replaceChildren();
  }

  renderMessage(m) {
    const mine = m.userId === this.me.id;
    const bodyEl = el('div', { class: 'body' });
    if (m.deleted) {
      bodyEl.textContent = 'This message was deleted';
    } else if (IMAGE_RE.test(m.body)) {
      bodyEl.append(el('img', { class: 'gif', src: m.body, alt: 'GIF', loading: 'lazy' }));
    } else {
      const parts = m.body.split(URL_RE);
      for (const part of parts) {
        if (/^https?:\/\//.test(part)) {
          bodyEl.append(el('a', { href: part, target: '_blank', rel: 'noopener noreferrer', text: part, style: { color: '#8fc9ff' } }));
        } else if (part) bodyEl.append(document.createTextNode(part));
      }
    }

    const replyMsg = m.replyTo ? this.messages.find((x) => x.id === m.replyTo) : null;
    const head = el(
      'div',
      { class: 'who' },
      el('b', { text: m.username }),
      el('span', { text: clock(m.createdAt) }),
      mine ? el('span', { text: '· you' }) : null,
    );

    const actions = el('div', { class: 'msg-actions' });
    if (!m.deleted) {
      actions.append(
        el('button', { class: 'btn link', text: 'Reply', onclick: () => this.setReply(m) }),
        el('button', { class: 'btn link', text: 'React', onclick: (e) => this.openReactionPicker(e.currentTarget, m) }),
      );
      if (mine || this.canModerate()) {
        actions.append(el('button', { class: 'btn link', text: 'Delete', onclick: () => this.send({ t: 'delete', messageId: m.id }) }));
      }
    }

    const node = el(
      'div',
      { class: `msg${m.deleted ? ' deleted' : ''}`, dataset: { id: m.id } },
      avatar({ username: m.username, avatar: m.avatar }, 'sm'),
      el(
        'div',
        {},
        head,
        replyMsg
          ? el('div', { class: 'reply-quote truncate', text: `${replyMsg.username}: ${replyMsg.body.slice(0, 80)}` })
          : null,
        bodyEl,
        el('div', { class: 'reactions' }),
        actions,
      ),
    );
    this.renderReactions(node, m);
    return node;
  }

  renderReactions(node, m) {
    const host = node.querySelector('.reactions');
    if (!host) return;
    const reactions = m.reactions || {};
    host.replaceChildren(
      ...Object.entries(reactions)
        .filter(([, users]) => users.length)
        .map(([emoji, users]) =>
          el('button', {
            class: `reaction${users.includes(this.me.id) ? ' mine' : ''}`,
            text: `${emoji} ${users.length}`,
            title: `${users.length} reaction${users.length > 1 ? 's' : ''}`,
            onclick: () => this.send({ t: 'react', messageId: m.id, emoji }),
          }),
        ),
    );
  }

  openReactionPicker(anchor, m) {
    document.querySelectorAll('.reaction-pop').forEach((n) => n.remove());
    const pop = el('div', { class: 'card tight reaction-pop', style: { position: 'absolute', zIndex: 30, padding: '6px', display: 'flex', gap: '2px' } });
    for (const emoji of EMOJI.slice(0, 8)) {
      pop.append(
        el('button', {
          class: 'btn link',
          text: emoji,
          style: { fontSize: '1rem' },
          onclick: () => {
            this.send({ t: 'react', messageId: m.id, emoji });
            pop.remove();
          },
        }),
      );
    }
    const rect = anchor.getBoundingClientRect();
    pop.style.left = Math.min(window.innerWidth - 240, rect.left) + 'px';
    pop.style.top = rect.bottom + window.scrollY + 4 + 'px';
    document.body.append(pop);
    setTimeout(() => document.addEventListener('click', () => pop.remove(), { once: true }), 0);
  }
}

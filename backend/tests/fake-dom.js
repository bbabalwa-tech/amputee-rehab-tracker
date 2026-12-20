/**
 * A tiny pretend web page ("DOM") for the page tests.
 *
 * app.js expects a browser. The tests run in Node, which has no page, so this
 * file builds just enough of one: elements that can hold other elements,
 * classes, attributes, text, keyboard focus, and click and key events that
 * travel up from the element to the document the way they do in a browser
 * (called "bubbling"). It is deliberately small. It only covers what app.js
 * uses, and it never draws anything.
 *
 * Selectors are limited to one class (".log-call-button") or one tag name
 * ("button"), which is all app.js asks for in the table.
 */
"use strict";

class FakeClassList {
  constructor() {
    this.names = new Set();
  }
  add(...names) {
    names.forEach((n) => this.names.add(n));
  }
  remove(...names) {
    names.forEach((n) => this.names.delete(n));
  }
  toggle(name, force) {
    const on = force === undefined ? !this.names.has(name) : force;
    if (on) this.names.add(name);
    else this.names.delete(name);
    return on;
  }
  contains(name) {
    return this.names.has(name);
  }
}

class FakeNode {
  constructor(doc, tagName) {
    this.ownerDocument = doc;
    this.tagName = tagName.toUpperCase();
    this.parentNode = null;
    this.children = [];
    this.classList = new FakeClassList();
    this.dataset = {};
    this.attributes = new Map();
    this.listeners = {};
    this.hidden = false;
    this.disabled = false;
    this.ownText = "";
    this.style = {}; // inline styles, for example a chart frame's height
  }

  get className() {
    return Array.from(this.classList.names).join(" ");
  }
  set className(value) {
    this.classList.names = new Set(String(value).split(/\s+/).filter(Boolean));
  }

  get textContent() {
    return this.ownText + this.children.map((c) => c.textContent).join("");
  }
  set textContent(value) {
    this.replaceChildren();
    this.ownText = String(value);
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }
  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }
  removeAttribute(name) {
    this.attributes.delete(name);
  }

  appendChild(node) {
    if (node.parentNode) node.remove();
    node.parentNode = this;
    this.children.push(node);
    return node;
  }
  append(...nodes) {
    nodes.forEach((n) => this.appendChild(n));
  }
  replaceChildren(...nodes) {
    this.children.forEach((c) => {
      c.parentNode = null;
    });
    this.children = [];
    this.ownText = "";
    nodes.forEach((n) => this.appendChild(n));
  }
  remove() {
    if (!this.parentNode) return;
    const siblings = this.parentNode.children;
    siblings.splice(siblings.indexOf(this), 1);
    this.parentNode = null;
  }
  replaceWith(node) {
    const parent = this.parentNode;
    if (!parent) return; // like a browser: nothing to replace in
    if (node.parentNode) node.remove();
    parent.children[parent.children.indexOf(this)] = node;
    node.parentNode = parent;
    this.parentNode = null;
  }

  get nextElementSibling() {
    if (!this.parentNode) return null;
    const siblings = this.parentNode.children;
    return siblings[siblings.indexOf(this) + 1] || null;
  }
  get isConnected() {
    let node = this;
    while (node.parentNode) node = node.parentNode;
    return node === this.ownerDocument.documentElement;
  }
  contains(other) {
    for (let node = other; node; node = node.parentNode) {
      if (node === this) return true;
    }
    return false;
  }

  querySelectorAll(selector) {
    const matches = (node) =>
      selector.startsWith(".")
        ? node.classList.contains(selector.slice(1))
        : node.tagName === selector.toUpperCase();
    const found = [];
    const walk = (node) =>
      node.children.forEach((child) => {
        if (matches(child)) found.push(child);
        walk(child);
      });
    walk(this);
    return found;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  addEventListener(type, listener) {
    (this.listeners[type] = this.listeners[type] || []).push(listener);
  }

  /** A browser only lets an element take focus if it is on the page and not disabled. */
  focus() {
    if (this.isConnected && !this.disabled) this.ownerDocument.activeElement = this;
  }
}

/** Builds a fresh pretend document. Elements fetched by id are made on first use. */
function makeDocument() {
  const doc = {
    byId: new Map(),
    createElement: (tag) => new FakeNode(doc, tag),
    createTextNode: (text) => {
      const node = new FakeNode(doc, "#text");
      node.ownText = String(text);
      return node;
    },
    getElementById(id) {
      if (!doc.byId.has(id)) {
        const el = new FakeNode(doc, "div");
        el.id = id;
        doc.body.appendChild(el);
        doc.byId.set(id, el);
      }
      return doc.byId.get(id);
    },
    querySelectorAll: (selector) => doc.documentElement.querySelectorAll(selector),
    querySelector: (selector) => doc.documentElement.querySelector(selector),
    listeners: {},
    addEventListener: FakeNode.prototype.addEventListener,
  };
  // The browser's "new Option(text, value)", which makes one <option> for a <select>.
  doc.Option = function Option(text, value) {
    const option = new FakeNode(doc, "option");
    option.textContent = text;
    option.value = value === undefined ? text : value;
    return option;
  };
  doc.documentElement = new FakeNode(doc, "html");
  doc.head = doc.documentElement.appendChild(new FakeNode(doc, "head"));
  doc.body = doc.documentElement.appendChild(new FakeNode(doc, "body"));
  doc.activeElement = doc.body;
  return doc;
}

/**
 * Sends an event from `target` up through its parents to the document, like
 * a browser does, and returns it (to check event.defaultPrevented).
 */
function dispatch(target, type, extra) {
  const event = Object.assign(
    {
      type,
      target,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
    },
    extra
  );
  // Like a browser, work out the route first: an element taken off the page
  // by a listener on the way still lets the event finish its route. An
  // element that is not on the page never reaches the document.
  const route = [];
  for (let node = target; node; node = node.parentNode) route.push(node);
  if (target.isConnected) route.push(target.ownerDocument);
  route.forEach((node) => (node.listeners[type] || []).forEach((listener) => listener(event)));
  return event;
}

/** A mouse click or a tap. Like a browser, a disabled button ignores it. */
function click(target) {
  if (target.disabled) return null;
  return dispatch(target, "click");
}

/**
 * A key press on whatever has focus. Enter on a button also clicks it, as in
 * a browser, unless a listener prevented that.
 */
function pressKey(doc, key, extra) {
  const target = doc.activeElement;
  const event = dispatch(target, "keydown", Object.assign({ key, repeat: false }, extra));
  if (key === "Enter" && target.tagName === "BUTTON" && !event.defaultPrevented) click(target);
  return event;
}

module.exports = { makeDocument, dispatch, click, pressKey };

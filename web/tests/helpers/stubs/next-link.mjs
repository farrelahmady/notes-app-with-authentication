import React from "react";

export default function Link({ href, children, prefetch: _prefetch, replace: _replace, ...rest }) {
  return React.createElement("a", { href: String(href), ...rest }, children);
}

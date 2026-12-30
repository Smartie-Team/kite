import { Children, createElement, Fragment, type ReactNode } from "react";
import { template } from "@/i18n";

/** tr for sentences with more than words in them: trx`Forwarded from ${<b>{name}</b>}`. The translation may put it elsewhere. */
export function trx(parts: TemplateStringsArray, ...values: ReactNode[]): ReactNode {
  const pieces = template(parts).split(/\{(\d+)\}/);
  return createElement(Fragment, null, ...Children.toArray(pieces.map((p, i) => (i % 2 ? values[Number(p)] : p))));
}

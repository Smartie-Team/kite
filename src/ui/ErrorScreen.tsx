import { tr } from "@/i18n";
import { Component, type ReactNode } from "react";
import { copyText } from "@/platform";
import { Button } from "./kit";

/** Shown instead of a blank page when rendering fails. Messages are safe on the server, so reloading is enough. */
export class ErrorScreen extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError = (error: Error) => ({ error });
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="auth"><div className="auth-card" role="alert">
        <h1>{tr`Something broke`}</h1>
        <p>{tr`Your messages are safe. Reload to carry on.`}</p>
        <Button onClick={() => location.reload()}>{tr`Reload`}</Button>
        <Button variant="plain" onClick={() => void copyText(`${error.message}\n${error.stack ?? ""}`)}>{tr`Copy error details`}</Button>
      </div></div>
    );
  }
}

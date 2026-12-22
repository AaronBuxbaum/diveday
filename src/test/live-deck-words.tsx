import { cleanup, render, screen } from "@testing-library/react";
import { LiveDeckWords } from "@/features/boarding/manifest-deck/LiveDeck";

export async function loadLiveDeckWords(): Promise<void> {
  render(<LiveDeckWords locale="en-US">{() => <p>Words loaded</p>}</LiveDeckWords>);
  await screen.findByText("Words loaded");
  cleanup();
}

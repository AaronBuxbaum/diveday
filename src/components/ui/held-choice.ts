/**
 * The ref of a radio or checkbox whose `checked` a component holds. React resets a form when its
 * action ends, and a native reset ticks what the page first drew; this makes that the held choice.
 */
export const heldChoice = (checked: boolean) => (input: HTMLInputElement | null) => {
  if (input) input.defaultChecked = checked;
};

// shadcn/ui native-select (copy-in, MIT): a styled native <select>
// for forms, where the platform picker beats a custom listbox.
import * as React from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "../../lib/utils";

const NativeSelect = React.forwardRef<
  HTMLSelectElement,
  React.ComponentProps<"select"> & { wrapperClassName?: string }
>(({ className, wrapperClassName, children, ...props }, ref) => (
  <div className={cn("group relative w-fit has-[select:disabled]:opacity-50", wrapperClassName)}>
    <select
      ref={ref}
      data-slot="native-select"
      className={cn(
        "h-9 w-full min-w-0 appearance-none rounded-md border border-input bg-background px-3 py-1 pr-9 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    >
      {children}
    </select>
    <ChevronDown
      aria-hidden="true"
      className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 opacity-50 select-none"
    />
  </div>
));
NativeSelect.displayName = "NativeSelect";

const NativeSelectOption = React.forwardRef<HTMLOptionElement, React.ComponentProps<"option">>(
  ({ ...props }, ref) => <option ref={ref} data-slot="native-select-option" {...props} />,
);
NativeSelectOption.displayName = "NativeSelectOption";

const NativeSelectOptGroup = React.forwardRef<HTMLOptGroupElement, React.ComponentProps<"optgroup">>(
  ({ ...props }, ref) => <optgroup ref={ref} data-slot="native-select-optgroup" {...props} />,
);
NativeSelectOptGroup.displayName = "NativeSelectOptGroup";

export { NativeSelect, NativeSelectOption, NativeSelectOptGroup };

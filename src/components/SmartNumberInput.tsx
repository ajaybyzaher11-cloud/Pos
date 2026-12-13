import React, { useRef } from 'react';

export interface SmartNumberInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> {
  value: string | number;
  onValueChange: (val: string) => void;
  restoreOnBlurIfEmpty?: boolean;
}

export const SmartNumberInput: React.FC<SmartNumberInputProps> = ({
  value,
  onValueChange,
  onFocus,
  onBlur,
  restoreOnBlurIfEmpty = false,
  ...props
}) => {
  const previousValueRef = useRef<string>('');

  const handleFocus = (e: React.FocusEvent<HTMLInputElement>) => {
    previousValueRef.current = value === undefined || value === null ? '' : String(value);
    onValueChange('');
    const el = e.currentTarget;
    setTimeout(() => {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 200);
    onFocus?.(e);
  };

  const handleBlur = (e: React.FocusEvent<HTMLInputElement>) => {
    if (
      restoreOnBlurIfEmpty &&
      e.currentTarget.value.trim() === '' &&
      previousValueRef.current !== ''
    ) {
      onValueChange(previousValueRef.current);
    }
    onBlur?.(e);
  };

  return (
    <input
      {...props}
      type="number"
      value={value}
      onFocus={handleFocus}
      onBlur={handleBlur}
      onChange={(e) => onValueChange(e.target.value)}
    />
  );
};

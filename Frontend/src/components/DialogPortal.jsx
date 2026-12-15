import React, { useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

let openCount = 0;
let previousOverflow;

// Native modal dialogs keep keyboard focus inside the topmost dialog and make
// the rest of the page inert. Two dialogs may overlap during an exit animation.
export default function DialogPortal({ label, onClose, children }) {
    const ref = useRef(null);
    useLayoutEffect(() => {
        const dialog = ref.current;
        dialog.showModal();
        if (openCount++ === 0) {
            previousOverflow = document.body.style.overflow;
            document.body.style.overflow = 'hidden';
        }
        return () => {
            dialog.close();
            if (--openCount === 0) document.body.style.overflow = previousOverflow;
        };
    }, []);

    return createPortal(
        <dialog
            ref={ref}
            aria-label={label}
            onCancel={event => {
                event.preventDefault();
                onClose();
            }}
            className="m-0 w-full h-full max-w-none max-h-none border-0 p-0 bg-transparent text-gray-100 backdrop:bg-transparent"
        >
            {children}
        </dialog>,
        document.body
    );
}

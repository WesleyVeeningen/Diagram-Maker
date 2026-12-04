// The logo mark (src/ui/theme/logo-mark.svg), inline so the ink follows currentColor and
// the placed mark takes the accent token.
export function LogoMark() {
    return (
        <svg className="dm-logo" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
            <path
                d="M2 8V2h6M22 16v6h-6"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="square"
            />
            <rect x="6" y="13" width="3" height="5" rx="0.5" fill="currentColor" />
            <rect x="10.5" y="9.5" width="3" height="8.5" rx="0.5" fill="currentColor" />
            <rect x="15" y="6" width="3" height="12" rx="0.5" className="dm-logo-accent" />
        </svg>
    );
}

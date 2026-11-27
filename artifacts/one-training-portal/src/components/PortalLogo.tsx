type PortalLogoProps = {
  className?: string;
};

export function PortalLogo({ className }: PortalLogoProps) {
  return (
    <img
      className={className}
      src={`${import.meta.env.BASE_URL}one-logo.png`}
      alt="ONE Inteligência"
    />
  );
}

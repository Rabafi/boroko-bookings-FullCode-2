export {};

declare global {
  interface Window {
    /** Set and cleared by AdminCentral; consumed by its section navigation. */
    __adminNavigate?: (section: string) => void;
  }
}
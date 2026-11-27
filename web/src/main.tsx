import { forwardRef, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link as RouterLink } from 'react-router-dom';
import { LinkProvider, Toasty, TooltipProvider, type LinkComponentProps } from '@cloudflare/kumo';
import App from './App';
import { TooltipLayer } from './components/Tooltip';
import { ErrorBoundary } from './components/ui';
import { applyTheme } from './theme';
import './styles.css';

applyTheme();

const AppLink = forwardRef<HTMLAnchorElement, LinkComponentProps>(({ href = '', to: _to, ...rest }, ref) =>
  /^(https?:|mailto:|#)/.test(href) || rest.target === '_blank' ? <a ref={ref} href={href} {...rest} /> : <RouterLink ref={ref} to={href} {...rest} />
);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <BrowserRouter>
        <LinkProvider component={AppLink}>
          <TooltipProvider>
            <Toasty>
              <App />
              <TooltipLayer />
            </Toasty>
          </TooltipProvider>
        </LinkProvider>
      </BrowserRouter>
    </ErrorBoundary>
  </StrictMode>
);

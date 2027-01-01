/**
 * Search Page Bundle
 * Only includes functionality needed for the search page
 */

import '../utils/footer-year.js';
import { debounce } from '../utils/performance.js';
import { safeQuerySelector, escapeHTML, safeUrl } from '../utils/safe-dom.js';
import { parseLocalDate } from '../utils/dates.js';
import { addEventListenerWithCleanup } from '../utils/event-cleanup.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('SearchPage');

// Search-specific functionality
async function initializeSearchPage() {
  // Main search interface
  const searchContainer = safeQuerySelector('#search-interface');
  if (searchContainer) {
    await initializeSearchInterface(searchContainer);
  }

  // Advanced search filters
  const filtersContainer = safeQuerySelector('#search-filters');
  if (filtersContainer) {
    initializeSearchFilters(filtersContainer);
  }

  // Search results container
  const resultsContainer = safeQuerySelector('#search-results');
  if (resultsContainer) {
    initializeSearchResults(resultsContainer);
  }

  // Handle URL search parameters
  handleURLSearchParams();
}

async function initializeSearchInterface(container) {
  container.innerHTML = `
        <div class="search-main">
            <div class="search-input-container">
                <input type="search" 
                       id="main-search-input" 
                       placeholder="Search meetings, newsletters, and more..." 
                       aria-label="Search site content"
                       autocomplete="off">
                <button id="search-button" class="btn-primary" aria-label="Search">
                    🔍 Search
                </button>
            </div>
            <div class="search-suggestions" id="search-suggestions" aria-live="polite"></div>
        </div>
        
        <div class="search-stats" id="search-stats" aria-live="polite"></div>
    `;

  const searchInput = container.querySelector('#main-search-input');
  const searchButton = container.querySelector('#search-button');
  const suggestionsContainer = container.querySelector('#search-suggestions');
  const _statsContainer = container.querySelector('#search-stats');

  // Load search engine
  let searchEngine = null;
  try {
    const { SearchEngine } = await import('../modules/search-engine.js');
    searchEngine = new SearchEngine();
    await searchEngine.initialize();
    // Search engine initialized successfully
  } catch (error) {
    logger.error('Failed to initialize search engine:', error);
    showSearchError('Search functionality is temporarily unavailable.');
    return;
  }

  // Debounced search function
  const performSearch = debounce(async (query) => {
    if (!query.trim()) {
      clearSearchResults();
      suggestionsContainer.innerHTML = '';
      return;
    }

    try {
      const results = await searchEngine.search(query);
      displaySearchResults(results, query);
      updateSearchStats(results.length, query);

      // Clear suggestions when showing results
      suggestionsContainer.innerHTML = '';

    } catch (error) {
      logger.error('Search failed:', error);
      showSearchError('Search failed. Please try again.');
    }
  }, 300);

  // Auto-suggestions function
  const showSuggestions = debounce(async (query) => {
    if (!query.trim() || query.length < 2) {
      suggestionsContainer.innerHTML = '';
      return;
    }

    try {
      const suggestions = await searchEngine.getSuggestions(query, 5);

      if (suggestions.length > 0) {
        const html = suggestions.map(suggestion => `
                    <button class="search-suggestion" data-query="${escapeHTML(suggestion)}">
                        ${highlightMatch(suggestion, query)}
                    </button>
                `).join('');

        suggestionsContainer.innerHTML = `
                    <div class="suggestions-list">
                        ${html}
                    </div>
                `;

        // Add click handlers for suggestions
        suggestionsContainer.querySelectorAll('.search-suggestion').forEach(button => {
          addEventListenerWithCleanup(button, 'click', (e) => {
            const {query} = e.target.dataset;
            searchInput.value = query;
            performSearch(query);
            suggestionsContainer.innerHTML = '';
          });
        });
      } else {
        suggestionsContainer.innerHTML = '';
      }

    } catch (error) {
      logger.error('Suggestions failed:', error);
      suggestionsContainer.innerHTML = '';
    }
  }, 500);

  // Event listeners
  addEventListenerWithCleanup(searchInput, 'input', (e) => {
    const query = e.target.value;
    showSuggestions(query);

    // Update URL without triggering navigation
    updateURLWithQuery(query, false);
  });

  addEventListenerWithCleanup(searchInput, 'keypress', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      performSearch(searchInput.value);
    }
  });

  addEventListenerWithCleanup(searchButton, 'click', () => {
    performSearch(searchInput.value);
  });

  // Hide suggestions when clicking outside
  addEventListenerWithCleanup(document, 'click', (e) => {
    if (!container.contains(e.target)) {
      suggestionsContainer.innerHTML = '';
    }
  });

  // Store search engine reference for other functions
  window.siteSearchEngine = searchEngine;
}

function initializeSearchFilters(container) {
  container.innerHTML = `
        <details class="search-filters-details">
            <summary>Advanced Search Options</summary>
            <div class="filters-grid">
                <div class="filter-group">
                    <label for="content-type-filter">Content Type:</label>
                    <select id="content-type-filter">
                        <option value="">All Content</option>
                        <option value="meetings">Meetings</option>
                        <option value="newsletters">Newsletters</option>
                        <option value="pages">Pages</option>
                    </select>
                </div>
                
                <div class="filter-group">
                    <label for="date-range-filter">Date Range:</label>
                    <select id="date-range-filter">
                        <option value="">Any Time</option>
                        <option value="last-month">Last Month</option>
                        <option value="last-3-months">Last 3 Months</option>
                        <option value="last-year">Last Year</option>
                        <option value="custom">Custom Range</option>
                    </select>
                </div>
                
                <div class="filter-group date-range-custom" style="display: none;">
                    <label for="date-from">From:</label>
                    <input type="date" id="date-from">
                    <label for="date-to">To:</label>
                    <input type="date" id="date-to">
                </div>
                
                <div class="filter-group">
                    <label for="sort-filter">Sort By:</label>
                    <select id="sort-filter">
                        <option value="relevance">Relevance</option>
                        <option value="date-desc">Newest First</option>
                        <option value="date-asc">Oldest First</option>
                        <option value="title">Title A-Z</option>
                    </select>
                </div>
                
                <div class="filter-actions">
                    <button id="apply-filters" class="btn-secondary">Apply Filters</button>
                    <button id="clear-filters" class="btn-outline">Clear</button>
                </div>
            </div>
        </details>
    `;

  // Handle custom date range
  const dateRangeFilter = container.querySelector('#date-range-filter');
  const customDateRange = container.querySelector('.date-range-custom');

  addEventListenerWithCleanup(dateRangeFilter, 'change', (e) => {
    customDateRange.style.display = e.target.value === 'custom' ? 'block' : 'none';
  });

  // Apply filters
  const applyFiltersButton = container.querySelector('#apply-filters');
  addEventListenerWithCleanup(applyFiltersButton, 'click', applySearchFilters);

  // Clear filters
  const clearFiltersButton = container.querySelector('#clear-filters');
  addEventListenerWithCleanup(clearFiltersButton, 'click', clearSearchFilters);
}

function initializeSearchResults(container) {
  container.innerHTML = `
        <div id="results-container" class="results-container">
            <!-- Search results will be displayed here -->
        </div>
        <div id="results-pagination" class="results-pagination">
            <!-- Pagination will be displayed here -->
        </div>
    `;
}

function displaySearchResults(results, query) {
  const container = safeQuerySelector('#results-container');
  if (!container) {return;}

  if (results.length === 0) {
    // Escape user input to prevent XSS attacks
    const escapedQuery = escapeHTML(query);
    container.innerHTML = `
            <div class="no-results">
                <h3>No results found for "${escapedQuery}"</h3>
                <p>Try adjusting your search terms or using different keywords.</p>
                <div class="search-tips">
                    <h4>Search Tips:</h4>
                    <ul>
                        <li>Use different keywords or synonyms</li>
                        <li>Check your spelling</li>
                        <li>Try broader search terms</li>
                        <li>Use fewer words</li>
                    </ul>
                </div>
            </div>
        `;
    return;
  }

  const maxScore = Math.max(...results.map(r => r.score || 0), 1);

  const html = results.map((result, index) => {
    const resultUrl = safeUrl(result.url, '');
    const downloadUrl = safeUrl(result.downloadUrl, '');
    return `
        <article class="search-result" data-index="${index}">
            <header class="result-header">
                <h3 class="result-title">
                    ${resultUrl ? `<a href="${escapeHTML(resultUrl)}" target="_blank" rel="noopener">
                        ${highlightMatch(result.title, query)}
                    </a>` : highlightMatch(result.title, query)}
                </h3>
                <div class="result-meta">
                    <span class="result-type">${escapeHTML(formatContentType(result.type))}</span>
                    ${result.date ? `<time datetime="${escapeHTML(result.date)}">${escapeHTML(formatDate(result.date))}</time>` : ''}
                    ${result.score ? `<span class="result-score">${Math.round((result.score / maxScore) * 100)}% match</span>` : ''}
                </div>
            </header>

            <div class="result-content">
                ${result.excerpt ? `<p class="result-excerpt">${highlightMatch(result.excerpt, query)}</p>` : ''}
                ${result.tags && result.tags.length > 0 ? `
                    <div class="result-tags">
                        ${result.tags.map(tag => `<span class="tag">${escapeHTML(tag)}</span>`).join('')}
                    </div>
                ` : ''}
            </div>

            <footer class="result-actions">
                ${resultUrl ? `<a href="${escapeHTML(resultUrl)}" class="btn-outline btn-small" aria-label="View full content: ${escapeHTML(result.title)}">View Full Content</a>` : ''}
                ${downloadUrl ? `<a href="${escapeHTML(downloadUrl)}" class="btn-outline btn-small" aria-label="Download: ${escapeHTML(result.title)}">Download</a>` : ''}
            </footer>
        </article>
    `;
  }).join('');

  container.innerHTML = html;

}

function updateSearchStats(count, query) {
  const container = safeQuerySelector('#search-stats');
  if (!container) {return;}

  // Escape user input to prevent XSS attacks
  const escapedQuery = escapeHTML(query);
  container.innerHTML = `
        <p class="search-stats-text">
            Found <strong>${count}</strong> result${count !== 1 ? 's' : ''} for "<em>${escapedQuery}</em>"
        </p>
    `;
}

function clearSearchResults() {
  const container = safeQuerySelector('#results-container');
  if (container) {
    container.innerHTML = '';
  }

  const stats = safeQuerySelector('#search-stats');
  if (stats) {
    stats.innerHTML = '';
  }
}

function showSearchError(message) {
  // #search-stats is the page's live region; put the short message there so
  // the failure is announced, and keep the full error block in the results.
  const stats = safeQuerySelector('#search-stats');
  if (stats) {
    stats.textContent = message;
  }

  const container = safeQuerySelector('#results-container');
  if (container) {
    container.innerHTML = `
            <div class="search-error">
                <h3>Search Error</h3>
                <p>${escapeHTML(message)}</p>
                <button onclick="location.reload()" class="btn-secondary">Refresh Page</button>
            </div>
        `;
  }
}

function applySearchFilters() {
  const currentQuery = safeQuerySelector('#main-search-input')?.value;
  if (!currentQuery || !window.siteSearchEngine) {return;}

  const filters = {
    contentType: safeQuerySelector('#content-type-filter')?.value,
    dateRange: safeQuerySelector('#date-range-filter')?.value,
    dateFrom: safeQuerySelector('#date-from')?.value,
    dateTo: safeQuerySelector('#date-to')?.value,
    sortBy: safeQuerySelector('#sort-filter')?.value || 'relevance'
  };

  // Apply search with filters
  window.siteSearchEngine.search(currentQuery, filters)
    .then(results => {
      displaySearchResults(results, currentQuery);
      updateSearchStats(results.length, currentQuery);
    })
    .catch(error => {
      logger.error('Filtered search failed:', error);
      showSearchError('Search with filters failed. Please try again.');
    });
}

function clearSearchFilters() {
  const contentType = safeQuerySelector('#content-type-filter');
  if (contentType) {
    contentType.value = '';
  }
  const dateRange = safeQuerySelector('#date-range-filter');
  if (dateRange) {
    dateRange.value = '';
  }
  const dateFrom = safeQuerySelector('#date-from');
  if (dateFrom) {
    dateFrom.value = '';
  }
  const dateTo = safeQuerySelector('#date-to');
  if (dateTo) {
    dateTo.value = '';
  }
  const sortFilter = safeQuerySelector('#sort-filter');
  if (sortFilter) {
    sortFilter.value = 'relevance';
  }

  // Hide custom date range
  const customRange = safeQuerySelector('.date-range-custom');
  if (customRange) {
    customRange.style.display = 'none';
  }

  // Re-run search without filters
  applySearchFilters();
}

function handleURLSearchParams() {
  const urlParams = new URLSearchParams(window.location.search);
  const query = urlParams.get('q');

  if (query) {
    const searchInput = safeQuerySelector('#main-search-input');
    if (searchInput && window.siteSearchEngine) {
      searchInput.value = query;
      window.siteSearchEngine.search(query)
        .then(results => {
          displaySearchResults(results, query);
          updateSearchStats(results.length, query);
        })
        .catch(error => {
          logger.error('URL parameter search failed:', error);
        });
    }
  }
}

function updateURLWithQuery(query, pushState = true) {
  const url = new URL(window.location);

  if (query.trim()) {
    url.searchParams.set('q', query);
  } else {
    url.searchParams.delete('q');
  }

  if (pushState) {
    window.history.pushState({}, '', url.toString());
  } else {
    window.history.replaceState({}, '', url.toString());
  }
}

// Utility functions
/**
 * Escape text for HTML and wrap each occurrence of a query term in <mark>.
 * Matching runs on the raw text and each piece is escaped separately, so a
 * term can never match inside an entity the escaping introduced (searching
 * "amp" or "quot" used to split "&amp;" / "&quot;" and garble the output).
 */
function highlightMatch(text, query) {
  const raw = typeof text === 'string' ? text : '';
  const queryTerms = query.split(' ')
    .map(term => term.trim())
    .filter(term => term.length > 0)
    .map(term => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')); // Escape regex special chars

  if (queryTerms.length === 0) {
    return escapeHTML(raw);
  }

  const regex = new RegExp(`(${queryTerms.join('|')})`, 'gi');
  // split() with a capturing group puts the matches at the odd indexes
  return raw.split(regex)
    .map((part, i) => (i % 2 === 1 ? `<mark>${escapeHTML(part)}</mark>` : escapeHTML(part)))
    .join('');
}

function formatContentType(type) {
  const types = {
    'meetings': 'Meeting',
    'newsletters': 'Newsletter',
    'pages': 'Page',
    'events': 'Event'
  };
  return types[type] || 'Content';
}

function formatDate(dateString) {
  const date = parseLocalDate(dateString);
  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric'
  });
}

// Initialize when DOM is ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initializeSearchPage);
} else {
  initializeSearchPage();
}

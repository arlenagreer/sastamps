/**
 * Modal Component
 * Handles modal dialogs for event details and other content
 */

import { escapeHTML, safeUrl } from './utils/safe-dom.js';
import { meetingCalendarUrl, hasTime, isClubUpcoming, formatLongDate } from './utils/meeting-calendar.js';

export class Modal {
  constructor() {
    this.modal = null;
    this.isOpen = false;
    this.focusableElements = null;
    this.previousFocus = null;
    this.currentMeeting = null;
    // Set by the meetings page: onRsvp(meeting, button) opens its RSVP form,
    // renderRsvpButton(button, meeting) labels the button. Without them the
    // dialog shows no RSVP button.
    this.onRsvp = null;
    this.renderRsvpButton = null;
    this.init();
  }

  /**
     * Initialize modal component
     */
  init() {
    this.createModal();
    this.bindEvents();
  }

  /**
     * Create modal HTML structure
     */
  createModal() {
    const existingModal = document.getElementById('event-modal');
    if (existingModal) {
      existingModal.remove();
    }

    const modalHTML = `
            <div id="event-modal" class="modal-overlay" role="dialog" aria-modal="true" aria-labelledby="modal-title" aria-hidden="true">
                <div class="modal-container">
                    <div class="modal-header">
                        <h2 id="modal-title" class="modal-title">Event Details</h2>
                        <button type="button" class="modal-close" aria-label="Close modal">
                            <i class="fas fa-times"></i>
                        </button>
                    </div>
                    <div class="modal-content">
                        <div id="modal-body" class="modal-body">
                            <!-- Content will be dynamically inserted here -->
                        </div>
                    </div>
                    <div class="modal-footer">
                        <button type="button" class="btn btn-secondary modal-rsvp-btn" aria-haspopup="dialog" hidden>RSVP</button>
                        <a class="btn btn-primary modal-calendar-link" href="#" download hidden><i class="fas fa-calendar-plus" aria-hidden="true"></i> Add to Calendar</a>
                        <button type="button" class="btn btn-secondary modal-close-btn">Close</button>
                    </div>
                </div>
            </div>
        `;

    // Insert modal into DOM
    document.body.insertAdjacentHTML('beforeend', modalHTML);
    this.modal = document.getElementById('event-modal');
  }

  /**
     * Bind event listeners
     */
  bindEvents() {
    // Close button clicks
    const closeButtons = this.modal.querySelectorAll('.modal-close, .modal-close-btn');
    closeButtons.forEach(button => {
      button.addEventListener('click', () => this.close());
    });

    // RSVP (an upcoming meeting, on a page that handles it)
    const rsvpButton = this.modal.querySelector('.modal-rsvp-btn');
    if (rsvpButton) {
      rsvpButton.addEventListener('click', () => {
        if (this.currentMeeting && typeof this.onRsvp === 'function') {
          this.onRsvp(this.currentMeeting, rsvpButton);
        }
      });
    }

    // Overlay click
    this.modal.addEventListener('click', (e) => {
      if (e.target === this.modal) {
        this.close();
      }
    });

    // Escape key
    document.addEventListener('keydown', (e) => {
      // Not while a dialog opened over this one (the RSVP form) is open:
      // that Escape is the RSVP form's.
      if (e.key === 'Escape' && this.isOpen && !e.defaultPrevented && !document.querySelector('dialog[open]')) {
        this.close();
      }
    });

    // Tab key (focus trap). On the document, not the dialog: clicking plain
    // text moves focus to the page, and the next Tab must come back here.
    document.addEventListener('keydown', (e) => {
      // The RSVP form, opened over this one, keeps focus to itself.
      if (e.key === 'Tab' && this.isOpen && this.modal.classList.contains('modal-open') && !document.querySelector('dialog[open]')) {
        this.trapFocus(e);
      }
    });
  }

  /**
     * Open modal with content
     * @param {Object} meetingData - Meeting data object
     */
  open(meetingData) {
    if (this.isOpen) { return; }

    this.previousFocus = document.activeElement;
    this.populateContent(meetingData);

    this.modal.style.display = 'flex';
    this.modal.setAttribute('aria-hidden', 'false');

    // Small delay for smooth animation
    setTimeout(() => {
      this.modal.classList.add('modal-open');
      this.isOpen = true;

      // Focus first focusable element
      this.setFocusableElements();
      if (this.focusableElements.length > 0) {
        this.focusableElements[0].focus();
      }
    }, 10);

    // Prevent body scroll
    document.body.style.overflow = 'hidden';
  }

  /**
     * Close modal
     */
  close() {
    if (!this.isOpen) { return; }

    this.modal.classList.remove('modal-open');
    this.modal.setAttribute('aria-hidden', 'true');

    setTimeout(() => {
      this.modal.style.display = 'none';
      this.isOpen = false;
    }, 300);

    // Restore body scroll
    document.body.style.overflow = '';

    // Restore focus
    if (this.previousFocus) {
      this.previousFocus.focus();
    }
  }

  /**
     * Populate modal content with meeting data
     * @param {Object} meeting - Meeting data object
     */
  populateContent(meeting) {
    const modalTitle = this.modal.querySelector('#modal-title');
    const modalBody = this.modal.querySelector('#modal-body');

    modalTitle.textContent = meeting.title;
    this.currentMeeting = meeting;

    // RSVP only for a meeting still to come, and only where a form exists
    const rsvpButton = this.modal.querySelector('.modal-rsvp-btn');
    if (rsvpButton) {
      const canRsvp = typeof this.onRsvp === 'function' && !meeting.cancelled && isClubUpcoming(meeting.date);
      rsvpButton.hidden = !canRsvp;
      rsvpButton.dataset.meetingId = canRsvp ? meeting.id : '';
      if (canRsvp && typeof this.renderRsvpButton === 'function') {
        this.renderRsvpButton(rsvpButton, meeting);
      }
    }

    // Build detailed content
    const content = this.buildMeetingContent(meeting);
    modalBody.innerHTML = content;

    // Single-meeting .ics, for a meeting that is still to come
    const calendarLink = this.modal.querySelector('.modal-calendar-link');
    if (calendarLink) {
      const upcoming = isClubUpcoming(meeting.date);
      const url = upcoming ? safeUrl(meetingCalendarUrl(meeting), '') : '';
      calendarLink.hidden = !url;
      calendarLink.setAttribute('href', url || '#');
      calendarLink.setAttribute('aria-label', url ? `Add to Calendar: ${meeting.title}` : 'Add to Calendar');
    }
  }

  /**
     * Build meeting content HTML
     * @param {Object} meeting - Meeting data object
     * @returns {string} HTML content
     */
  buildMeetingContent(meeting) {
    const formattedDate = formatLongDate(meeting.date);

    const eventTypeClass = `event-type-${meeting.type}`;
    const cancelledClass = meeting.cancelled ? 'event-cancelled' : '';
    const past = !meeting.cancelled && !isClubUpcoming(meeting.date);
    // A cancelled Friday has no schedule, place, programme or contact to show.
    const live = !meeting.cancelled;

    const content = `
            <div class="event-details ${escapeHTML(eventTypeClass)} ${cancelledClass}">
                ${meeting.cancelled ? '<div class="cancelled-banner"><i class="fas fa-exclamation-triangle" aria-hidden="true"></i> No meeting this Friday</div>' : ''}
                ${past ? '<p class="past-notice">This meeting has already taken place.</p>' : ''}

                <div class="event-meta">
                    <div class="event-date">
                        <i class="fas fa-calendar"></i>
                        <span>${escapeHTML(formattedDate)}</span>
                    </div>
                    <div class="event-type">
                        <i class="fas fa-tag"></i>
                        <span class="type-badge type-${escapeHTML(meeting.type)}">${escapeHTML(this.capitalizeFirst(meeting.type))}</span>
                    </div>
                </div>

                ${live && meeting.time ? this.buildTimeSection(meeting.time) : ''}
                ${live && meeting.location ? this.buildLocationSection(meeting.location) : ''}
                ${live && meeting.presenter ? this.buildPresenterSection(meeting.presenter) : ''}
                ${meeting.description ? this.buildDescriptionSection(meeting.description) : ''}
                ${live && meeting.agenda ? this.buildAgendaSection(meeting.agenda) : ''}
                ${live && meeting.specialNotes ? this.buildSpecialNotesSection(meeting.specialNotes) : ''}
                ${live && meeting.requirements ? this.buildRequirementsSection(meeting.requirements) : ''}
                ${live && meeting.contact ? this.buildContactSection(meeting.contact) : ''}
            </div>
        `;

    return content;
  }

  /**
     * Build time section
     * @param {Object} time - Time object
     * @returns {string} HTML content
     */
  buildTimeSection(time) {
    return `
            <div class="detail-section">
                <h3><i class="fas fa-clock"></i> Schedule</h3>
                <div class="time-details">
                    ${hasTime(time.doorsOpen) && time.doorsOpen !== time.meetingStart ? `<div class="time-item"><strong>Doors Open:</strong> ${escapeHTML(time.doorsOpen)}</div>` : ''}
                    ${hasTime(time.bogStart) ? `<div class="time-item"><strong>Board of Governors:</strong> ${escapeHTML(time.bogStart)}</div>` : ''}
                    ${hasTime(time.meetingStart) ? `<div class="time-item"><strong>Meeting Start:</strong> ${escapeHTML(time.meetingStart)}</div>` : ''}
                    ${hasTime(time.meetingEnd) ? `<div class="time-item"><strong>Meeting End:</strong> ${escapeHTML(time.meetingEnd)}</div>` : ''}
                </div>
            </div>
        `;
  }

  /**
     * Build location section
     * @param {Object} location - Location object
     * @returns {string} HTML content
     */
  buildLocationSection(location) {
    const {address} = location;
    const fullAddress = address ?
      `${address.street}, ${address.city}, ${address.state} ${address.zipCode}` : '';

    return `
            <div class="detail-section">
                <h3><i class="fas fa-map-marker-alt"></i> Location</h3>
                <div class="location-details">
                    <div class="location-name">${escapeHTML(location.name)}</div>
                    ${location.building ? `<div class="location-building">${escapeHTML(location.building)}</div>` : ''}
                    ${location.room ? `<div class="location-room">${escapeHTML(location.room)}</div>` : ''}
                    ${fullAddress ? `<div class="location-address">${escapeHTML(fullAddress)}</div>` : ''}
                </div>
            </div>
        `;
  }

  /**
     * Build presenter section
     * @param {Object} presenter - Presenter object
     * @returns {string} HTML content
     */
  buildPresenterSection(presenter) {
    return `
            <div class="detail-section">
                <h3><i class="fas fa-user"></i> Presenter</h3>
                <div class="presenter-details">
                    <div class="presenter-name">${escapeHTML(presenter.name)}</div>
                    ${presenter.bio ? `<div class="presenter-bio">${escapeHTML(presenter.bio)}</div>` : ''}
                </div>
            </div>
        `;
  }

  /**
     * Build description section
     * @param {string} description - Event description
     * @returns {string} HTML content
     */
  buildDescriptionSection(description) {
    return `
            <div class="detail-section">
                <h3><i class="fas fa-info-circle"></i> Description</h3>
                <div class="description-content">
                    ${escapeHTML(description)}
                </div>
            </div>
        `;
  }

  /**
     * Build agenda section
     * @param {Array} agenda - Agenda items array
     * @returns {string} HTML content
     */
  buildAgendaSection(agenda) {
    const agendaItems = agenda.map(item => `
            <div class="agenda-item">
                <div class="agenda-time">${escapeHTML(item.time)}</div>
                <div class="agenda-content">
                    <div class="agenda-title">${escapeHTML(item.item)}</div>
                    ${item.presenter ? `<div class="agenda-presenter">Presenter: ${escapeHTML(item.presenter)}</div>` : ''}
                </div>
            </div>
        `).join('');

    return `
            <div class="detail-section">
                <h3><i class="fas fa-list"></i> Agenda</h3>
                <div class="agenda-list">
                    ${agendaItems}
                </div>
            </div>
        `;
  }

  /**
     * Build special notes section
     * @param {Array} notes - Special notes array
     * @returns {string} HTML content
     */
  buildSpecialNotesSection(notes) {
    const noteItems = notes.map(note => `<li>${escapeHTML(note)}</li>`).join('');

    return `
            <div class="detail-section">
                <h3><i class="fas fa-exclamation-circle"></i> Special Notes</h3>
                <ul class="special-notes">
                    ${noteItems}
                </ul>
            </div>
        `;
  }

  /**
     * Build requirements section
     * @param {Object} requirements - Requirements object
     * @returns {string} HTML content
     */
  buildRequirementsSection(requirements) {
    let content = `
            <div class="detail-section">
                <h3><i class="fas fa-clipboard-check"></i> Requirements</h3>
                <div class="requirements-list">
        `;

    if (requirements.rsvpRequired !== undefined) {
      content += `<div class="requirement-item">
                <i class="fas fa-${requirements.rsvpRequired ? 'check' : 'times'}"></i>
                RSVP ${requirements.rsvpRequired ? 'Required' : 'Not Required'}
            </div>`;
    }

    if (requirements.membershipRequired !== undefined) {
      content += `<div class="requirement-item">
                <i class="fas fa-${requirements.membershipRequired ? 'check' : 'times'}"></i>
                Membership ${requirements.membershipRequired ? 'Required' : 'Not Required'}
            </div>`;
    }

    if (requirements.bringItems && requirements.bringItems.length > 0) {
      const items = requirements.bringItems.map(item => `<li>${escapeHTML(item)}</li>`).join('');
      content += `<div class="requirement-item">
                <strong>Bring:</strong>
                <ul>${items}</ul>
            </div>`;
    }

    content += '</div></div>';
    return content;
  }

  /**
     * Build contact section
     * @param {Object} contact - Contact object
     * @returns {string} HTML content
     */
  buildContactSection(contact) {
    return `
            <div class="detail-section">
                <h3><i class="fas fa-envelope"></i> Contact</h3>
                <div class="contact-details">
                    <div class="contact-name">${escapeHTML(contact.name)}</div>
                    ${contact.email ? `<div class="contact-email">
                        <a href="mailto:${escapeHTML(contact.email)}">
                            <i class="fas fa-envelope"></i> ${escapeHTML(contact.email)}
                        </a>
                    </div>` : ''}
                    ${contact.phone ? `<div class="contact-phone">
                        <a href="tel:${escapeHTML(contact.phone)}">
                            <i class="fas fa-phone"></i> ${escapeHTML(contact.phone)}
                        </a>
                    </div>` : ''}
                </div>
            </div>
        `;
  }

  /**
     * Set focusable elements for accessibility
     */
  setFocusableElements() {
    const focusableSelectors = [
      'button',
      '[href]',
      'input',
      'select',
      'textarea',
      '[tabindex]:not([tabindex="-1"])'
    ];

    this.focusableElements = Array.from(
      this.modal.querySelectorAll(focusableSelectors.join(','))
    ).filter(el => !el.disabled && !el.hidden);
  }

  /**
     * Trap focus within modal
     * @param {Event} e - Keyboard event
     */
  trapFocus(e) {
    this.setFocusableElements();
    if (this.focusableElements.length === 0) { return; }

    const firstElement = this.focusableElements[0];
    const lastElement = this.focusableElements[this.focusableElements.length - 1];

    if (!this.modal.contains(document.activeElement)) {
      (e.shiftKey ? lastElement : firstElement).focus();
      e.preventDefault();
      return;
    }

    if (e.shiftKey) {
      if (document.activeElement === firstElement) {
        lastElement.focus();
        e.preventDefault();
      }
    } else {
      if (document.activeElement === lastElement) {
        firstElement.focus();
        e.preventDefault();
      }
    }
  }

  /**
     * Capitalize first letter of string
     * @param {string} str - String to capitalize
     * @returns {string} Capitalized string
     */
  capitalizeFirst(str) {
    return str.charAt(0).toUpperCase() + str.slice(1);
  }
}

// Export singleton instance
export const modal = new Modal();

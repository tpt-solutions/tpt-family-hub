//! Per-peer connection state machine.
//!
//! States: `Idle` -> `Offering` (we sent an offer) or `Answering` (we got an offer)
//! -> `Connected`. Any failure moves to `Failed`, and a `Failed` peer can be
//! retried a bounded number of times before it stays failed.
//!
//! This module is pure: it holds no sockets and no timers. The caller reports
//! events and acts on the returned [`Action`]s.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    Idle,
    Offering,
    Answering,
    Connected,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Event {
    /// The user asked to connect to this peer and we are starting an offer.
    StartOffer,
    /// We received an offer from the peer.
    ReceivedOffer,
    /// We received the answer to our offer.
    ReceivedAnswer,
    /// The data channel opened.
    ChannelOpen,
    /// The connection failed or was lost.
    Failure,
    /// The caller decided to try again.
    Retry,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    /// Create and send an offer.
    SendOffer,
    /// Create and send an answer.
    SendAnswer,
    /// Start the retry backoff timer for attempt `attempt`.
    ScheduleRetry { attempt: u32 },
    /// Nothing to do.
    None,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Peer {
    state: State,
    failures: u32,
    max_retries: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InvalidTransition {
    pub state: State,
    pub event: Event,
}

impl Peer {
    pub fn new(max_retries: u32) -> Self {
        Peer {
            state: State::Idle,
            failures: 0,
            max_retries,
        }
    }

    pub fn state(&self) -> State {
        self.state
    }

    pub fn failures(&self) -> u32 {
        self.failures
    }

    /// Apply an event. Returns the action the caller should take, or an error for an
    /// event that makes no sense in the current state.
    pub fn handle(&mut self, event: Event) -> Result<Action, InvalidTransition> {
        use Event::*;
        use State::*;
        let (next, action) = match (self.state, event) {
            (Idle, StartOffer) | (Failed, StartOffer) => (Offering, Action::SendOffer),
            (Idle, ReceivedOffer) | (Failed, ReceivedOffer) => (Answering, Action::SendAnswer),
            (Offering, ReceivedAnswer) => (Connected, Action::None),
            (Offering, ChannelOpen) | (Answering, ChannelOpen) => (Connected, Action::None),
            (Offering, Failure) | (Answering, Failure) | (Connected, Failure) => {
                self.failures += 1;
                if self.failures <= self.max_retries {
                    (Failed, Action::ScheduleRetry { attempt: self.failures })
                } else {
                    (Failed, Action::None)
                }
            }
            (Failed, Retry) if self.failures <= self.max_retries => (Idle, Action::None),
            _ => return Err(InvalidTransition { state: self.state, event }),
        };
        if next == Connected {
            self.failures = 0;
        }
        self.state = next;
        Ok(action)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offer_then_answer_connects() {
        let mut p = Peer::new(3);
        assert_eq!(p.handle(Event::StartOffer), Ok(Action::SendOffer));
        assert_eq!(p.state(), State::Offering);
        p.handle(Event::ReceivedAnswer).unwrap();
        assert_eq!(p.state(), State::Connected);
    }

    #[test]
    fn answering_side_connects_on_channel_open() {
        let mut p = Peer::new(3);
        assert_eq!(p.handle(Event::ReceivedOffer), Ok(Action::SendAnswer));
        p.handle(Event::ChannelOpen).unwrap();
        assert_eq!(p.state(), State::Connected);
    }

    #[test]
    fn failure_schedules_retries_until_the_limit() {
        let mut p = Peer::new(2);
        p.handle(Event::StartOffer).unwrap();
        assert_eq!(p.handle(Event::Failure), Ok(Action::ScheduleRetry { attempt: 1 }));
        p.handle(Event::Retry).unwrap();
        assert_eq!(p.handle(Event::StartOffer), Ok(Action::SendOffer));
        assert_eq!(p.handle(Event::Failure), Ok(Action::ScheduleRetry { attempt: 2 }));
        p.handle(Event::Retry).unwrap();
        p.handle(Event::StartOffer).unwrap();
        // Third failure exceeds max_retries = 2: stays failed, nothing scheduled.
        assert_eq!(p.handle(Event::Failure), Ok(Action::None));
        assert_eq!(p.state(), State::Failed);
        assert_eq!(p.handle(Event::Retry), Err(InvalidTransition { state: State::Failed, event: Event::Retry }));
    }

    #[test]
    fn a_successful_connection_resets_the_failure_count() {
        let mut p = Peer::new(1);
        p.handle(Event::StartOffer).unwrap();
        p.handle(Event::Failure).unwrap();
        p.handle(Event::Retry).unwrap();
        p.handle(Event::StartOffer).unwrap();
        p.handle(Event::ReceivedAnswer).unwrap();
        assert_eq!(p.failures(), 0);
    }

    #[test]
    fn invalid_events_are_rejected_without_changing_state() {
        let mut p = Peer::new(3);
        let err = p.handle(Event::ReceivedAnswer).unwrap_err();
        assert_eq!(err.state, State::Idle);
        assert_eq!(p.state(), State::Idle);
    }

    #[test]
    fn connected_peer_that_drops_can_be_retried() {
        let mut p = Peer::new(3);
        p.handle(Event::ReceivedOffer).unwrap();
        p.handle(Event::ChannelOpen).unwrap();
        assert_eq!(p.handle(Event::Failure), Ok(Action::ScheduleRetry { attempt: 1 }));
        p.handle(Event::Retry).unwrap();
        assert_eq!(p.state(), State::Idle);
    }
}

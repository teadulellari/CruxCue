package dev.cruxcue.sample.user;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class UserServiceTest {

    private UserRepository repository;
    private UserService service;

    @BeforeEach
    void setUp() {
        repository = new UserRepository();
        repository.save(new User(1L, "Ada"));
        service = new UserService(repository);
    }

    @Test
    void returnsAnExistingUser() {
        assertThat(service.getUser(1L).displayName()).isEqualTo("Ada");
    }

    @Test
    void updatesTheDisplayName() {
        User updated = service.updateUser(1L, "  Grace  ");

        assertThat(updated.displayName()).isEqualTo("Grace");
        assertThat(service.getUser(1L)).isEqualTo(updated);
    }

    @Test
    void rejectsAnUnknownUser() {
        assertThatThrownBy(() -> service.getUser(99L))
                .isInstanceOf(UserNotFoundException.class);
    }
}

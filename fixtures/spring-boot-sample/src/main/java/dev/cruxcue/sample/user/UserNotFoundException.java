package dev.cruxcue.sample.user;

public class UserNotFoundException extends RuntimeException {

    public UserNotFoundException(long id) {
        super("User %d was not found".formatted(id));
    }
}

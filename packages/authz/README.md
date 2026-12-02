# @tatara/authz

Part of [tatara](https://github.com/mohammed-bageri/tatara).

## Authorization Permissions

The authorization routes require these permissions:

- `role:read` - View roles in the organization
- `role:create` - Create custom roles
- `role:update` - Update custom roles
- `role:delete` - Delete custom roles
- `member:read` - View members and their role assignments
- `member:assign-roles` - Assign or revoke roles to/from members
- `member:grant` - Grant or deny individual permissions to members (overlays)
- `audit_log:read` - View authorization audit log

Built-in roles (such as `admin`) should grant these permissions as needed. `member:assign-roles` and `member:grant` are privilege escalation paths and should only be granted to trusted administrators.

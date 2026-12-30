ALTER TABLE `Instance`
  MODIFY `stateInstance` ENUM('notAuthorized', 'authorized', 'yellowCard', 'blocked', 'starting', 'pendingPassword', 'suspended') NULL,
  ADD COLUMN `channelType` ENUM('whatsapp', 'telegram') NOT NULL DEFAULT 'whatsapp';

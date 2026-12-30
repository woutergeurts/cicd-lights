# installation

Execute the following programs
```
sudo cp cicd-lights.service /etc/systemd/system/cicd-lights.service
sudo systemctl daemon-reload
sudo systemctl enable --now cicd-lights
```

## diagnostic commands

status with ``` systemctl status cicd-lights ```

view logs with ``` journalctl -u cicd-lights -f ```
